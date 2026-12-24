import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ATTACHMENT_TYPES, MAX_SYSTEM_CHARS, type Attachment, type AttachmentType } from "./claude-cli";
import type { AskOptions, AskResult } from "./claude-runner";

/**
 * The private AI address apps get (RENVER_AI_URL). It answers only on this computer (or the Docker bridge on Linux), only
 * with an app's own token, and never to a web browser. Nothing is logged. Each app has one conversation with Claude:
 * Claude Code keeps it (in its own session files) so later requests remember earlier ones, until the app resets it.
 * Answers from the fallback model are not part of that conversation.
 *
 *   POST /v1/ask     { "prompt": "...", "system": "optional instructions",
 *                      "attachments": [{ "type": "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf",
 *                                        "data": "<base64>" }] }   (attachments only for apps allowed to send files)
 *                    -> { ok: true, text, source: "claude" | "fallback", model }
 *   POST /v1/reset   -> { ok: true }   (starts a new conversation; the old one is deleted)
 *   GET  /v1/health  -> { ok: true, claude, fallbackModel }
 */

export const AI_GATEWAY_PORT = 11480;
export const MAX_BODY_BYTES = 256 * 1024;
/** The body limit for an app allowed to send pictures and PDFs (base64 makes files about a third larger). */
export const MAX_FILES_BODY_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 10;
/** Claude accepts pictures up to 5 MB each. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;

export const bodyLimitFor = (allowsFiles: boolean): number => (allowsFiles ? MAX_FILES_BODY_BYTES : MAX_BODY_BYTES);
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
  /** Whether the app may send pictures and PDFs (switched on per app in the panel; off by default). */
  allowsFiles: (projectId: string) => boolean;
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

type Parsed = { ok: true; prompt: string; system: string | null; attachments: Attachment[] } | { ok: false; response: GatewayResponse };

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The first bytes each kind of file starts with, so a file is what it says it is. */
function looksLike(type: AttachmentType, bytes: Buffer): boolean {
  const starts = (prefix: number[] | string, at = 0) => {
    const expected = typeof prefix === "string" ? Buffer.from(prefix, "latin1") : Buffer.from(prefix);
    return expected.equals(bytes.subarray(at, at + expected.length));
  };
  switch (type) {
    case "image/png":
      return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return starts([0xff, 0xd8, 0xff]);
    case "image/gif":
      return starts("GIF87a") || starts("GIF89a");
    case "image/webp":
      return starts("RIFF") && starts("WEBP", 8);
    case "application/pdf":
      return starts("%PDF-");
  }
}

type AttachmentsParsed = { ok: true; attachments: Attachment[] } | { ok: false; response: GatewayResponse };

function parseAttachments(value: unknown): AttachmentsParsed {
  if (value === undefined || value === null) return { ok: true, attachments: [] };
  if (!Array.isArray(value)) return { ok: false, response: refuse(400, "attachments must be a list.") };
  if (value.length > MAX_ATTACHMENTS) return { ok: false, response: refuse(400, `Send at most ${MAX_ATTACHMENTS} attachments.`) };
  const attachments: Attachment[] = [];
  for (const [index, item] of value.entries()) {
    const file = (item ?? {}) as { type?: unknown; data?: unknown };
    const label = `attachments[${index}]`;
    if (typeof file.type !== "string" || !(ATTACHMENT_TYPES as readonly string[]).includes(file.type)) {
      return { ok: false, response: refuse(400, `${label}: type must be one of ${ATTACHMENT_TYPES.join(", ")}.`) };
    }
    const type = file.type as AttachmentType;
    if (typeof file.data !== "string" || !file.data || file.data.length % 4 !== 0 || !BASE64.test(file.data)) {
      return { ok: false, response: refuse(400, `${label}: data must be the file in base64.`) };
    }
    const bytes = Buffer.from(file.data, "base64");
    const limit = type === "application/pdf" ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
    if (bytes.length > limit) return { ok: false, response: refuse(413, `${label} is larger than ${limit / (1024 * 1024)} MB.`) };
    if (!looksLike(type, bytes)) return { ok: false, response: refuse(400, `${label} is not a valid ${type} file.`) };
    attachments.push({ type, data: file.data });
  }
  return { ok: true, attachments };
}

function parseAsk(raw: string): Parsed {
  let body: { prompt?: unknown; system?: unknown; attachments?: unknown };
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
  const files = parseAttachments(body.attachments);
  if (!files.ok) return files;
  return { ok: true, prompt: body.prompt, system, attachments: files.attachments };
}

async function answer(prompt: string, system: string | null, options: AskOptions, deps: GatewayDeps): Promise<GatewayResponse> {
  const fromClaude = await deps.claude.ask(system, prompt, options);
  if (!fromClaude.ok && fromClaude.reason === "cancelled") return refuse(499, "The request was cancelled.");
  if (fromClaude.ok) {
    deps.record("claude");
    return { status: 200, body: { ok: true, text: fromClaude.text, source: "claude", model: null } };
  }
  // The local model cannot see pictures or PDFs, so it must not answer as if it had.
  const model = options.attachments?.length ? null : deps.fallbackModel();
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
  if (parsed.attachments.length > 0 && !deps.allowsFiles(projectId)) {
    return refuse(403, "Pictures and PDFs are not switched on for this app. Turn them on in the app's Claude card in RenVer.");
  }
  // Checked again when its turn comes, so a request from an app switched off while it waited never runs.
  const token = bearerToken(request.authorization) ?? "";
  const stillAllowed = () => deps.findProject(token) === projectId;
  const sessionId = deps.sessionFor(projectId);
  const options: AskOptions = {
    key: projectId,
    signal: request.signal,
    stillAllowed,
    ...(sessionId ? { session: { id: sessionId } } : {}),
    ...(parsed.attachments.length > 0 ? { attachments: parsed.attachments } : {}),
  };
  return answer(parsed.prompt, parsed.system, options, deps);
}
