import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { MAX_SYSTEM_CHARS } from "./claude-cli";
import type { AskOptions, AskResult } from "./claude-runner";

/**
 * The private AI address apps get (RENVER_AI_URL). It answers only on this computer (or the Docker bridge on Linux), only
 * with an app's own token, and never to a web browser. Nothing is logged. Each app has one conversation with Claude:
 * Claude Code keeps it (in its own session files) so later requests remember earlier ones, until the app resets it.
 * Answers from the fallback model are not part of that conversation.
 *
 *   POST /v1/ask     { "prompt": "...", "system": "optional instructions" }
 *                    -> { ok: true, text, source: "claude" | "fallback", model }
 *   POST /v1/reset   -> { ok: true }   (starts a new conversation; the old one is deleted)
 *   GET  /v1/health  -> { ok: true, claude, fallbackModel }
 */

export const AI_GATEWAY_PORT = 11480;
export const MAX_BODY_BYTES = 256 * 1024;
const MAX_PROMPT_CHARS = 200_000;
const TOKEN_PREFIX = "rva_";
const TOKEN_BYTES = 32;

export function newAppToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Which project a token belongs to. Compares hashes in constant time, so timing reveals nothing. */
export function matchToken(token: string, entries: readonly { projectId: string; hash: string }[]): string | null {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const presented = Buffer.from(hashToken(token), "hex");
  let found: string | null = null;
  for (const entry of entries) {
    const stored = Buffer.from(entry.hash, "hex");
    if (stored.length === presented.length && timingSafeEqual(stored, presented)) found = entry.projectId;
  }
  return found;
}

export function bearerToken(header: string | null): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return match ? match[1]! : null;
}

/** A sliding window per app: at most `max` requests in `windowMs`. */
export function createRateLimiter({ max, windowMs, now }: { max: number; windowMs: number; now: () => number }) {
  const seen = new Map<string, number[]>();
  return {
    allow(key: string): boolean {
      const t = now();
      const recent = (seen.get(key) ?? []).filter((at) => t - at < windowMs);
      if (recent.length >= max) {
        seen.set(key, recent);
        return false;
      }
      seen.set(key, [...recent, t]);
      return true;
    },
  };
}

export type FallbackResult = { ok: true; text: string; model: string } | { ok: false; error: string };
export type GatewayEvent = "claude" | "fallback" | "failed";

export interface GatewayDeps {
  findProject: (token: string) => string | null;
  allow: (projectId: string) => boolean;
  claude: { ask: (system: string | null, prompt: string, options?: AskOptions) => Promise<AskResult> };
  /** The chosen local model answers instead, when Claude Code cannot. */
  fallback: (model: string, system: string | null, prompt: string) => Promise<FallbackResult>;
  fallbackModel: () => string | null;
  claudeInstalled: () => boolean;
  /** Counts what happened (never what was asked). */
  record: (event: GatewayEvent) => void;
  /** The app's conversation (a session id), or null to answer without one. */
  sessionFor: (projectId: string) => string | null;
  /** Starts a new conversation for the app and deletes the old one. */
  resetSession: (projectId: string) => void;
}

export interface GatewayRequest {
  method: string;
  path: string;
  authorization: string | null;
  /** Browsers always send Origin on such requests; apps' server code does not. */
  origin: string | null;
  body: string;
  /** Aborted when the app hangs up before the answer is ready. */
  signal?: AbortSignal;
}

export interface GatewayResponse {
  status: number;
  body: Record<string, unknown>;
}

const refuse = (status: number, error: string): GatewayResponse => ({ status, body: { ok: false, error } });

type Parsed = { ok: true; prompt: string; system: string | null } | { ok: false; response: GatewayResponse };

function parseAsk(raw: string): Parsed {
  let body: { prompt?: unknown; system?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return { ok: false, response: refuse(400, "Send JSON: { \"prompt\": \"...\" }.") };
  }
  if (!body || typeof body !== "object" || typeof body.prompt !== "string" || !body.prompt.trim()) {
    return { ok: false, response: refuse(400, "Send a prompt: { \"prompt\": \"...\" }.") };
  }
  if (body.system !== undefined && body.system !== null && typeof body.system !== "string") {
    return { ok: false, response: refuse(400, "system must be text.") };
  }
  if (body.prompt.length > MAX_PROMPT_CHARS) return { ok: false, response: refuse(413, `The prompt is longer than ${MAX_PROMPT_CHARS} characters.`) };
  const system = typeof body.system === "string" && body.system.trim() ? body.system : null;
  if (system && system.length > MAX_SYSTEM_CHARS) return { ok: false, response: refuse(413, `system is longer than ${MAX_SYSTEM_CHARS} characters.`) };
  return { ok: true, prompt: body.prompt, system };
}

async function answer(prompt: string, system: string | null, options: AskOptions, deps: GatewayDeps): Promise<GatewayResponse> {
  const fromClaude = await deps.claude.ask(system, prompt, options);
  if (!fromClaude.ok && fromClaude.reason === "cancelled") return refuse(499, "The request was cancelled.");
  if (fromClaude.ok) {
    deps.record("claude");
    return { status: 200, body: { ok: true, text: fromClaude.text, source: "claude", model: null } };
  }
  const model = deps.fallbackModel();
  if (model) {
    const fromFallback = await deps.fallback(model, system, prompt);
    if (fromFallback.ok) {
      deps.record("fallback");
      return { status: 200, body: { ok: true, text: fromFallback.text, source: "fallback", model: fromFallback.model } };
    }
  }
  deps.record("failed");
  return refuse(503, "No AI answer is available right now. Try again later.");
}

/**
 * Checks who is asking before anything else is read: no browser, and a valid app token. Returns the project id, or the
 * refusal to send. The server calls this before it reads the body.
 */
export function preAuthorize(request: Pick<GatewayRequest, "authorization" | "origin">, deps: Pick<GatewayDeps, "findProject">): { ok: true; projectId: string } | { ok: false; response: GatewayResponse } {
  if (request.origin !== null) return { ok: false, response: refuse(403, "This address is for app servers, not web pages.") };
  const token = bearerToken(request.authorization);
  const projectId = token ? deps.findProject(token) : null;
  return projectId ? { ok: true, projectId } : { ok: false, response: refuse(401, "A valid RENVER_AI_TOKEN is required.") };
}

export async function handleGatewayRequest(request: GatewayRequest, deps: GatewayDeps): Promise<GatewayResponse> {
  const who = preAuthorize(request, deps);
  if (!who.ok) return who.response;
  const projectId = who.projectId;

  if (request.method === "GET" && request.path === "/v1/health") {
    return { status: 200, body: { ok: true, claude: deps.claudeInstalled(), fallbackModel: deps.fallbackModel() } };
  }
  const isAsk = request.method === "POST" && request.path === "/v1/ask";
  const isReset = request.method === "POST" && request.path === "/v1/reset";
  if (!isAsk && !isReset) return refuse(404, "Use POST /v1/ask, POST /v1/reset or GET /v1/health.");
  if (!deps.allow(projectId)) return refuse(429, "Too many AI requests from this app. Wait a minute.");
  if (isReset) {
    deps.resetSession(projectId);
    return { status: 200, body: { ok: true } };
  }

  const parsed = parseAsk(request.body);
  if (!parsed.ok) return parsed.response;
  // Checked again when its turn comes, so a request from an app switched off while it waited never runs.
  const token = bearerToken(request.authorization) ?? "";
  const stillAllowed = () => deps.findProject(token) === projectId;
  const sessionId = deps.sessionFor(projectId);
  const options: AskOptions = { key: projectId, signal: request.signal, stillAllowed, ...(sessionId ? { session: { id: sessionId } } : {}) };
  return answer(parsed.prompt, parsed.system, options, deps);
}
