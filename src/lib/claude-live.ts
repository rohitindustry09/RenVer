import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { AI_GATEWAY_PORT, createRateLimiter, hashToken, matchToken, newAppToken, type GatewayDeps, type GatewayEvent } from "./ai-gateway";
import { claudeChildEnv, findClaude, parseClaudeFlags, parseClaudeVersion, validateClaudeModel, type ClaudeModel } from "./claude-cli";
import { createClaudeRunner, type ClaudeRunner } from "./claude-runner";
import { config } from "./config";
import { getSetting, listProjects, setSetting, type Project } from "./db";
import { ollamaClient } from "./ollama-live";
import { decryptEnv, encryptEnv } from "./secrets";

const run = promisify(execFile);
const VERSION_TIMEOUT_MS = 10_000;
const MODEL_KEY = "claude:model";
const FALLBACK_KEY = "claude:fallback_model";
const REQUESTS_PER_MINUTE = 30;
const MINUTE_MS = 60_000;
const TOKEN_CACHE_MS = 5000;
const MAX_FALLBACK_WAITING = 4;
/** How an app's container reaches the gateway on this computer. */
export const CONTAINER_AI_URL = `http://host.docker.internal:${AI_GATEWAY_PORT}`;

const exists = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

export const claudeBinary = (): string | null => findClaude(process.platform, process.env, exists);

export interface ClaudeDetected {
  installed: boolean;
  /** Only ever sent to a signed-in admin. */
  path: string | null;
  version: string | null;
}

/** Runs `claude --version`. It does not sign in or send anything. */
export async function detectClaude(): Promise<ClaudeDetected> {
  const binary = claudeBinary();
  if (!binary) return { installed: false, path: null, version: null };
  try {
    const { stdout } = await run(binary, ["--version"], { timeout: VERSION_TIMEOUT_MS, windowsHide: true, env: claudeChildEnv(process.env) as NodeJS.ProcessEnv });
    return { installed: true, path: binary, version: parseClaudeVersion(stdout) };
  } catch {
    return { installed: false, path: binary, version: null };
  }
}

const flagCache = new Map<string, { mtimeMs: number; flags: ReadonlySet<string> }>();

/** What the installed Claude Code knows, from `claude --help`. Read again when the program file changes (an update). */
async function claudeFlags(binary: string): Promise<ReadonlySet<string> | null> {
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(binary).mtimeMs;
  } catch {
    return null;
  }
  const cached = flagCache.get(binary);
  if (cached && cached.mtimeMs === mtimeMs) return cached.flags;
  try {
    const { stdout } = await run(binary, ["--help"], { timeout: VERSION_TIMEOUT_MS, windowsHide: true, env: claudeChildEnv(process.env) as NodeJS.ProcessEnv });
    const flags = parseClaudeFlags(stdout);
    flagCache.set(binary, { mtimeMs, flags });
    return flags;
  } catch {
    return null;
  }
}

export function getClaudeModel(): ClaudeModel | null {
  const checked = validateClaudeModel(getSetting(MODEL_KEY));
  return checked.ok ? checked.value : null;
}

export const setClaudeModel = (model: ClaudeModel | null): void => setSetting(MODEL_KEY, model);
export const getFallbackModel = (): string | null => getSetting(FALLBACK_KEY);
export const setFallbackModel = (model: string | null): void => setSetting(FALLBACK_KEY, model);

/** The empty folder Claude Code runs in, so it never starts inside a project or RenVer's own files. */
function sandboxDir(): string {
  const dir = path.join(config.dataDir, "claude-sandbox");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

interface Live {
  runner: ClaudeRunner;
  limiter: ReturnType<typeof createRateLimiter>;
  counts: Record<GatewayEvent, number>;
  tokens: { at: number; entries: { projectId: string; hash: string }[] } | null;
  fallbackChain: Promise<void>;
  fallbackWaiting: number;
}

const globalLive = globalThis as typeof globalThis & { __renverClaude?: Live };

function live(): Live {
  globalLive.__renverClaude ??= {
    runner: createClaudeRunner({
      findBinary: claudeBinary,
      spawn: (command, args, options) => spawn(command, args, { cwd: options.cwd, env: options.env as NodeJS.ProcessEnv, windowsHide: true, stdio: "pipe" }),
      sandboxDir,
      env: () => claudeChildEnv(process.env),
      model: getClaudeModel,
      flags: claudeFlags,
      now: Date.now,
    }),
    limiter: createRateLimiter({ max: REQUESTS_PER_MINUTE, windowMs: MINUTE_MS, now: Date.now }),
    counts: { claude: 0, fallback: 0, failed: 0 },
    tokens: null,
    fallbackChain: Promise.resolve(),
    fallbackWaiting: 0,
  };
  return globalLive.__renverClaude;
}

export const claudeRunner = (): ClaudeRunner => live().runner;

/** Encrypted with RenVer's own key, like app variables. */
export const encryptAppToken = (token: string): string => encryptEnv({ token })!;
const decryptAppToken = (payload: string): string | null => {
  try {
    return decryptEnv(payload).token ?? null;
  } catch {
    return null;
  }
};

/** A new token for an app, encrypted for storage. The plain token is only ever given to that app's container. */
export function newEncryptedAppToken(): string {
  return encryptAppToken(newAppToken());
}

/** Forget the token cache, so a switch-off takes effect on the very next request. */
export function forgetTokenCache(): void {
  live().tokens = null;
}

function tokenEntries(): { projectId: string; hash: string }[] {
  const state = live();
  if (state.tokens && Date.now() - state.tokens.at < TOKEN_CACHE_MS) return state.tokens.entries;
  const entries = listProjects().flatMap((project) => {
    const claude = project.config.claude;
    const token = claude?.enabled ? decryptAppToken(claude.tokenEncrypted) : null;
    return token ? [{ projectId: project.id, hash: hashToken(token) }] : [];
  });
  state.tokens = { at: Date.now(), entries };
  return entries;
}

let installedCache: { at: number; value: boolean } | null = null;
const claudeInstalledQuick = (): boolean => {
  if (!installedCache || Date.now() - installedCache.at > TOKEN_CACHE_MS) installedCache = { at: Date.now(), value: claudeBinary() !== null };
  return installedCache.value;
};

export function gatewayDeps(): GatewayDeps {
  const state = live();
  return {
    findProject: (token) => matchToken(token, tokenEntries()),
    allow: (projectId) => state.limiter.allow(projectId),
    claude: state.runner,
    fallback: async (model, system, prompt) => {
      // One local answer at a time, and only a few waiting: a busy Claude must not swamp this computer's memory.
      if (state.fallbackWaiting >= MAX_FALLBACK_WAITING) return { ok: false, error: "The local model is busy." };
      state.fallbackWaiting += 1;
      const previous = state.fallbackChain;
      let done: () => void = () => undefined;
      state.fallbackChain = new Promise<void>((resolve) => {
        done = resolve;
      });
      try {
        await previous;
        const result = await ollamaClient.complete(model, system, prompt);
        return result.ok ? { ok: true, text: result.reply, model } : { ok: false, error: result.error };
      } finally {
        state.fallbackWaiting -= 1;
        done();
      }
    },
    fallbackModel: getFallbackModel,
    claudeInstalled: claudeInstalledQuick,
    record: (event) => {
      state.counts[event] += 1;
    },
  };
}

/** What an app's container is told. Nothing unless Claude is switched on for it. */
export function projectClaudeEnv(project: Project): Record<string, string> {
  const claude = project.config.claude;
  const token = claude?.enabled ? decryptAppToken(claude.tokenEncrypted) : null;
  if (!token) return {};
  return { RENVER_AI_URL: CONTAINER_AI_URL, RENVER_AI_TOKEN: token, RENVER_AI_AVAILABLE: "true" };
}

export interface ClaudeOverview extends ClaudeDetected {
  model: ClaudeModel | null;
  fallbackModel: string | null;
  gateway: { listening: boolean; address: string | null; error: string | null };
  counts: Record<GatewayEvent, number>;
  load: { active: number; waiting: number };
  appsUsingIt: number;
}

export async function claudeOverview(gateway: ClaudeOverview["gateway"]): Promise<ClaudeOverview> {
  const detected = await detectClaude();
  const state = live();
  return {
    ...detected,
    model: getClaudeModel(),
    fallbackModel: getFallbackModel(),
    gateway,
    counts: { ...state.counts },
    load: state.runner.load(),
    appsUsingIt: listProjects().filter((p) => p.config.claude?.enabled).length,
  };
}
