import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolveBinary } from "./binaries";
import { getSetting, setSetting, type Project } from "./db";
import { getInstallPlan } from "./installer";
import { createOllamaClient } from "./ollama-client";
import { OLLAMA_PORT, ollamaProjectEnv } from "./ollama-env";
import { createJobRunner, sharedJobStore, type JobRunner } from "./ollama-jobs";
import { SUGGESTED_MODELS, memoryFit, type MemoryFit } from "./ollama-models";
import { validateModelName } from "./ollama-names";
import { parseVersion, type InstalledModel } from "./ollama-parse";
import { runnerIsMissing } from "./ollama-runner";
import { createServerControl, type ServerControl } from "./ollama-server";

const run = promisify(execFile);
const COMMAND_TIMEOUT_MS = 8000;
const BYTES_PER_MB = 1024 * 1024;
const BYTES_PER_GB = 1024 * BYTES_PER_MB;
const DEFAULT_MODEL_KEY = "ollama:default_model";
const LOOPBACK = "127.0.0.1";

/** The address containers use to reach this machine on Linux (Docker's bridge), if Docker has made one. */
export function bridgeAddress(): string | null {
  const found = os.networkInterfaces().docker0?.find((entry) => entry.family === "IPv4");
  return found?.address ?? null;
}

/** Where to look for the server: on Linux the Docker bridge first (that is where RenVer starts it), then this machine. */
function baseUrls(): string[] {
  const bridge = process.platform === "linux" ? bridgeAddress() : null;
  return [...(bridge ? [`http://${bridge}:${OLLAMA_PORT}`] : []), `http://${LOOPBACK}:${OLLAMA_PORT}`];
}

const client = createOllamaClient({ fetch: (...args) => fetch(...args), baseUrls, now: Date.now });

export interface Detected {
  installed: boolean;
  /** The path or command that works. Only ever sent to a signed-in admin. */
  command: string;
  version: string | null;
}

/** Runs `ollama --version`. Nothing is guessed: if it does not answer, it is not installed. */
export async function detectOllama(): Promise<Detected> {
  const command = resolveBinary("ollama");
  try {
    const { stdout, stderr } = await run(command, ["--version"], { timeout: COMMAND_TIMEOUT_MS, windowsHide: true });
    const version = parseVersion(`${stdout}\n${stderr}`);
    return { installed: version !== null, command, version };
  } catch {
    return { installed: false, command, version: null };
  }
}

/** Each program that keeps Ollama running: first what restarts the server (the tray or menu-bar app), then the server. */
const OLLAMA_PROGRAMS: Record<string, [string, string[]][]> = {
  win32: [
    ["taskkill", ["/IM", "ollama app.exe", "/T", "/F"]],
    ["taskkill", ["/IM", "ollama.exe", "/T", "/F"]],
  ],
  darwin: [
    ["pkill", ["-x", "Ollama"]],
    ["pkill", ["-x", "ollama"]],
  ],
};
const DEFAULT_PROGRAMS: [string, string[]][] = [["pkill", ["-x", "ollama"]]];

/** One that is not running is fine; whether Ollama really stopped is checked afterwards. */
async function killByName(): Promise<void> {
  for (const [command, args] of OLLAMA_PROGRAMS[process.platform] ?? DEFAULT_PROGRAMS) {
    await run(command, args, { timeout: COMMAND_TIMEOUT_MS, windowsHide: true }).catch(() => undefined);
  }
}

async function killPid(pid: number): Promise<void> {
  if (process.platform === "win32") {
    await run("taskkill", ["/PID", String(pid), "/T", "/F"], { timeout: COMMAND_TIMEOUT_MS, windowsHide: true }).catch(() => undefined);
    return;
  }
  process.kill(pid);
}

function spawnDetached(command: string, args: string[], env: Record<string, string>): number | null {
  const child = spawn(command, args, { env: env as NodeJS.ProcessEnv, detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
  return child.pid ?? null;
}

export function getDefaultModel(): string | null {
  return getSetting(DEFAULT_MODEL_KEY);
}

export function setDefaultModel(model: string | null): void {
  setSetting(DEFAULT_MODEL_KEY, model);
}

interface Live {
  jobs: JobRunner;
  server: ServerControl;
}

const globalLive = globalThis as typeof globalThis & { __renverOllama?: Live };

function live(): Live {
  globalLive.__renverOllama ??= {
    jobs: createJobRunner({ spawn: (command, args) => spawn(command, args, { windowsHide: true }), now: Date.now }, sharedJobStore()),
    server: createServerControl({
      binary: () => resolveBinary("ollama"),
      platform: process.platform,
      bridgeAddress,
      baseEnv: process.env,
      isRunning: async () => (await client.version()).running,
      spawnDetached,
      killPid,
      killByName,
      warm: (model) => client.warm(model),
      defaultModel: getDefaultModel,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    }),
  };
  return globalLive.__renverOllama;
}

/** Starts the server, after proving Ollama answers `--version` (so a missing install is reported at once, not after a wait). */
export async function startOllamaServer(): ReturnType<ServerControl["start"]> {
  if (!(await detectOllama()).installed) return { ok: false, error: "Ollama is not installed. Install it from the Setup page first." };
  return live().server.start();
}

export const ollamaJobs = (): JobRunner => live().jobs;
export const ollamaServer = (): ServerControl => live().server;
export const ollamaClient = client;

async function freeDiskGb(): Promise<number | null> {
  try {
    const where = process.env.OLLAMA_MODELS ?? path.join(os.homedir(), ".ollama");
    const stats = await statfs(fs.existsSync(where) ? where : os.homedir());
    return Math.floor((stats.bavail * stats.bsize) / BYTES_PER_GB);
  } catch {
    return null;
  }
}

export interface SuggestionView {
  name: string;
  label: string;
  note: string;
  ramMb: number;
  diskMb: number;
  installed: boolean;
  fit: MemoryFit;
  fitMessage: string;
}

export interface ModelView extends InstalledModel {
  /** About how much memory it needs while loaded, when known from the suggestions. */
  ramMb: number | null;
  fit: MemoryFit | null;
  fitMessage: string | null;
}

export interface AiOverview {
  platform: string;
  installed: boolean;
  command: string | null;
  version: string | null;
  running: boolean;
  needsRepair: boolean;
  defaultModel: string | null;
  models: ModelView[];
  suggestions: SuggestionView[];
  freeMemoryMb: number;
  totalMemoryMb: number;
  freeDiskGb: number | null;
  /** The commands to type by hand, and the download page. */
  manual: { command: string; downloadUrl: string };
}

const MANUAL_COMMAND: Record<string, string> = {
  win32: "winget install -e --id Ollama.Ollama",
  darwin: "brew install ollama",
  linux: "curl -fsSL https://ollama.com/install.sh | sh",
};

/** Everything the Local AI page shows, for a signed-in admin. */
export async function aiOverview(): Promise<AiOverview> {
  const [detected, server, disk] = await Promise.all([detectOllama(), client.version(), freeDiskGb()]);
  const models = server.running ? await client.models() : [];
  const freeMb = Math.floor(os.freemem() / BYTES_PER_MB);
  const totalMb = Math.floor(os.totalmem() / BYTES_PER_MB);
  const installedNames = new Set(models.map((m) => m.name));
  const known = new Map(SUGGESTED_MODELS.map((m) => [m.name, m]));
  return {
    platform: process.platform,
    installed: detected.installed,
    command: detected.installed ? detected.command : null,
    version: detected.version,
    running: server.running,
    needsRepair: detected.installed && runnerIsMissing(process.platform, detected.command, fs.existsSync),
    defaultModel: getDefaultModel(),
    models: models.map((model) => {
      const suggestion = known.get(model.name) ?? known.get(`${model.name}:latest`);
      const fit = suggestion ? memoryFit(suggestion.ramMb, freeMb, totalMb) : null;
      return { ...model, ramMb: suggestion?.ramMb ?? null, fit: fit?.state ?? null, fitMessage: fit?.message ?? null };
    }),
    suggestions: SUGGESTED_MODELS.map((model) => {
      const fit = memoryFit(model.ramMb, freeMb, totalMb);
      return { ...model, installed: installedNames.has(model.name), fit: fit.state, fitMessage: fit.message };
    }),
    freeMemoryMb: freeMb,
    totalMemoryMb: totalMb,
    freeDiskGb: disk,
    manual: { command: MANUAL_COMMAND[process.platform] ?? MANUAL_COMMAND.linux!, downloadUrl: "https://ollama.com/download" },
  };
}

/** What a container may learn: nothing about this machine, no paths, no keys. */
export interface PublicAiStatus {
  installed: boolean;
  running: boolean;
  url: string;
  defaultModel: string | null;
  models: string[];
}

export async function publicAiStatus(): Promise<PublicAiStatus> {
  const [detected, server] = await Promise.all([detectOllama(), client.version()]);
  const models = server.running ? await client.models() : [];
  return {
    installed: detected.installed,
    running: server.running,
    url: `http://host.docker.internal:${OLLAMA_PORT}`,
    defaultModel: getDefaultModel(),
    models: models.map((m) => m.name),
  };
}

/** Starts an install, or a repair (the same steps run again). */
export function startOllamaInstall(kind: "install" | "repair", isAdmin: boolean): { ok: true } | { ok: false; error: string; status: number } {
  const plan = getInstallPlan("ollama", process.platform, isAdmin);
  if (!plan.ok) return { ok: false, error: plan.error, status: 400 };
  const result = ollamaJobs().startSteps(kind, kind === "repair" ? "Repairing Ollama" : "Installing Ollama", plan.plan.steps);
  return result.ok ? { ok: true } : result;
}

export async function startModelPull(name: string): Promise<{ ok: true; id: string } | { ok: false; error: string; status: number }> {
  const detected = await detectOllama();
  if (!detected.installed) return { ok: false, error: "Ollama is not installed.", status: 400 };
  if (!(await client.version()).running) return { ok: false, error: "Ollama is not running. Start it first.", status: 409 };
  return ollamaJobs().startPull(detected.command, name);
}

export async function removeModel(name: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const checked = validateModelName(name);
  if (!checked.ok) return { ok: false, error: checked.error };
  const detected = await detectOllama();
  if (!detected.installed) return { ok: false, error: "Ollama is not installed." };
  try {
    await run(detected.command, ["rm", checked.value], { timeout: COMMAND_TIMEOUT_MS * 4, windowsHide: true });
    if (getDefaultModel() === checked.value) setDefaultModel(null);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `Could not remove the model: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  }
}

/** The settings a project's container is started with. Nothing unless it is switched on and Ollama is ready. */
export async function projectAiEnv(project: Project): Promise<Record<string, string>> {
  const setting = project.config.ollama;
  if (!setting?.enabled) return {};
  const [detected, server] = await Promise.all([detectOllama(), client.version()]);
  return ollamaProjectEnv({
    enabled: true,
    projectModel: setting.model ?? null,
    defaultModel: getDefaultModel(),
    installed: detected.installed,
    running: server.running,
  });
}
