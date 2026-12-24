import path from "node:path";

/**
 * Running the Claude Code CLI for apps, locked down. Everything here is pure (no processes, no files) so it can be tested.
 * The CLI is always started as a program with an argument list, never through a shell, and the prompt goes in on stdin.
 */

type Env = Record<string, string | undefined>;
type Exists = (file: string) => boolean;

export const CLAUDE_MODELS = ["opus", "sonnet", "haiku"] as const;
export type ClaudeModel = (typeof CLAUDE_MODELS)[number];

/** The longest app instructions accepted; Windows limits a whole command line to about 32,000 characters. */
export const MAX_SYSTEM_CHARS = 8000;

const BASE_SYSTEM_PROMPT = [
  "You are the AI service of one app hosted on RenVer. Requests come from that app's own code.",
  "You have no tools: you cannot run commands, read or write files, browse the web or contact anyone. Answer with text only.",
  "Never say you did something you cannot do. The message may start with the app's instructions; follow them for the task and the format.",
  "Earlier messages in this conversation came from the same app.",
].join("\n");

/** CLAUDE_PATH may name the program or the folder that holds it. */
function fromSetting(setting: string, platform: string, exists: Exists): string | null {
  const flavour = platform === "win32" ? path.win32 : path.posix;
  const exe = platform === "win32" ? "claude.exe" : "claude";
  const candidate = flavour.basename(setting).toLowerCase() === exe ? setting : flavour.join(setting, exe);
  return exists(candidate) ? candidate : null;
}

function pathDirs(platform: string, env: Env): string[] {
  const flavour = platform === "win32" ? path.win32 : path.posix;
  return (env.PATH ?? env.Path ?? "").split(flavour.delimiter).filter(Boolean);
}

/**
 * On Windows only a real claude.exe is used. An npm claude.cmd is followed to the claude.exe it starts. The copy on PATH
 * (the one `claude` runs in a terminal) wins over the native installer's folder.
 */
function findOnWindows(env: Env, exists: Exists): string | null {
  const w = path.win32;
  const candidates: string[] = [];
  for (const dir of pathDirs("win32", env)) {
    candidates.push(w.join(dir, "claude.exe"));
    if (exists(w.join(dir, "claude.cmd"))) candidates.push(w.join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"));
  }
  if (env.USERPROFILE) candidates.push(w.join(env.USERPROFILE, ".local", "bin", "claude.exe"));
  return candidates.find(exists) ?? null;
}

function findOnUnix(platform: string, env: Env, exists: Exists): string | null {
  const p = path.posix;
  const home = env.HOME;
  const candidates = [
    ...pathDirs(platform, env).map((dir) => p.join(dir, "claude")),
    ...(home ? [p.join(home, ".local", "bin", "claude"), p.join(home, ".claude", "local", "claude")] : []),
    "/usr/local/bin/claude",
    "/opt/homebrew/bin/claude",
  ];
  return candidates.find(exists) ?? null;
}

/** Where the Claude Code program is, or null when it is not installed. */
export function findClaude(platform: string, env: Env, exists: Exists): string | null {
  if (env.CLAUDE_PATH) {
    const found = fromSetting(env.CLAUDE_PATH, platform, exists);
    if (found) return found;
  }
  return platform === "win32" ? findOnWindows(env, exists) : findOnUnix(platform, env, exists);
}

export function validateClaudeModel(value: unknown): { ok: true; value: ClaudeModel | null } | { ok: false; error: string } {
  if (value === null || value === undefined || value === "") return { ok: true, value: null };
  if (typeof value === "string" && (CLAUDE_MODELS as readonly string[]).includes(value)) return { ok: true, value: value as ClaudeModel };
  return { ok: false, error: `Choose one of ${CLAUDE_MODELS.join(", ")}, or leave it empty for Claude Code's default.` };
}

/**
 * The text of a request: the app's instructions (if any) and then its request. It goes in on stdin, never on the
 * command line, where other programs on the computer and process logs could read it.
 */
export function stdinFor(appInstructions: string | null, prompt: string): string {
  return appInstructions ? `The app's instructions:\n${appInstructions}\n\n---\n\nThe request:\n${prompt}` : prompt;
}

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const ATTACHMENT_TYPES = [...IMAGE_TYPES, "application/pdf"] as const;
export type AttachmentType = (typeof ATTACHMENT_TYPES)[number];

/** A picture or PDF the app sends with a request, as base64. */
export interface Attachment {
  type: AttachmentType;
  data: string;
}

function attachmentBlock(file: Attachment) {
  const source = { type: "base64", media_type: file.type, data: file.data };
  return file.type === "application/pdf" ? { type: "document", source } : { type: "image", source };
}

/**
 * What is written to Claude Code's stdin: one JSON line holding the app's message (pictures and PDFs first, then the
 * text). Files go in here, never as paths, so Claude Code needs no file access to see them.
 */
export function claudeInput(appInstructions: string | null, prompt: string, attachments: readonly Attachment[]): string {
  const content = [...attachments.map(attachmentBlock), { type: "text", text: stdinFor(appInstructions, prompt) }];
  return `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
}

/**
 * Flags without which Claude Code is not run at all. Together they remove every tool, MCP server, skill and slash command,
 * ignore settings files, hooks, plugins and CLAUDE.md, keep file reads inside the empty working folder and save nothing.
 */
export const REQUIRED_FLAGS = [
  "--tools", "--disallowedTools", "--strict-mcp-config", "--no-session-persistence", "--system-prompt", "--permission-mode",
  "--safe-mode", "--restricted", "--disable-slash-commands", "--session-id", "--resume",
  "--input-format", "--output-format", "--verbose",
];

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A session id is a UUID and nothing else, so it can never smuggle another flag onto the command line. */
export const isSessionId = (value: unknown): value is string => typeof value === "string" && SESSION_ID.test(value);

/** An app's conversation: its session id, and whether it already exists (resume it) or not (start it). */
export interface SessionArgs {
  id: string;
  resume: boolean;
}

/** "missing" when Claude Code says the session to resume does not exist (yet). */
export function sessionProblem(output: string): "missing" | null {
  return /no conversation found with session id/i.test(output) ? "missing" : null;
}
/** Turns off every hook from the user's own settings as well (belt and braces with --safe-mode). */
const NO_HOOKS = JSON.stringify({ disableAllHooks: true });

/** The flags a Claude Code version knows, read from `claude --help`. */
export function parseClaudeFlags(help: string): Set<string> {
  return new Set([...help.matchAll(/^\s*(?:-\w,\s*)?(--[A-Za-z][\w-]*)/gm)].map((m) => m[1]!));
}

export function missingRequiredFlags(flags: ReadonlySet<string>): string[] {
  return REQUIRED_FLAGS.filter((flag) => !flags.has(flag));
}

function sessionFlags(session: SessionArgs | undefined): string[] {
  if (!session) return ["--no-session-persistence"];
  if (!isSessionId(session.id)) throw new Error("The app's session id is not valid.");
  return session.resume ? ["--resume", session.id] : ["--session-id", session.id];
}

/**
 * The arguments for one answer: only fixed text, the chosen model alias and the app's session id (a UUID). The app's
 * instructions and request are not here; they are written to stdin (see stdinFor). `flags` is what the installed
 * version knows. Without a session nothing is saved; with one, the app's conversation is kept so it can be resumed.
 */
export function lockedClaudeArgs(input: { model: ClaudeModel | null; flags: ReadonlySet<string>; session?: SessionArgs }): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    // Claude Code prints JSON lines in print mode only with --verbose; nothing else changes.
    "--verbose",
    ...sessionFlags(input.session),
    "--safe-mode",
    "--restricted",
    "--disable-slash-commands",
    ...(input.flags.has("--settings") ? ["--settings", NO_HOOKS] : []),
    "--strict-mcp-config",
    "--tools",
    "",
    "--disallowedTools",
    "mcp__*",
    "--permission-mode",
    "dontAsk",
    "--system-prompt",
    BASE_SYSTEM_PROMPT,
    ...(input.model ? ["--model", input.model] : []),
  ];
}

/** The only variables Claude Code is given: enough to find its login and run. RenVer's own secrets never reach it. */
const KEPT_VARIABLES = [
  "PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "windir", "ComSpec", "TEMP", "TMP", "TMPDIR",
  "USERPROFILE", "HOME", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles",
  "USERNAME", "USER", "LOGNAME", "LANG", "LC_ALL", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR",
  "CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY",
];

export function claudeChildEnv(base: Env): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of KEPT_VARIABLES) {
    const value = base[name];
    if (value !== undefined) kept[name] = value;
  }
  return {
    ...kept,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // Stops "@path" in a request from pulling a file into the prompt.
    CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    DISABLE_AUTOUPDATER: "1",
    NO_COLOR: "1",
  };
}

const MAX_ERROR_CHARS = 200;
const shorten = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, MAX_ERROR_CHARS);

interface ResultMessage {
  type?: unknown;
  is_error?: unknown;
  result?: unknown;
  subtype?: unknown;
}

function findResult(parsed: unknown): ResultMessage | null {
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const found = [...items].reverse().find((item) => item && typeof item === "object" && (item as ResultMessage).type === "result");
  return (found as ResultMessage | undefined) ?? null;
}

/** Reads JSON lines; lines that are not JSON are skipped. */
function parseLines(text: string): unknown[] {
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });
}

/** Reads what `claude -p` printed: one JSON value (--output-format json) or JSON lines (stream-json). */
export function parseClaudeOutput(stdout: string): { ok: true; text: string } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    parsed = parseLines(stdout);
  }
  const result = findResult(parsed);
  if (!result) return { ok: false, error: "Claude Code did not print an answer RenVer could read." };
  const text = typeof result.result === "string" ? result.result : "";
  if (result.is_error === true) return { ok: false, error: shorten(text) || `Claude Code failed (${String(result.subtype ?? "error")}).` };
  return { ok: true, text };
}

export function parseClaudeVersion(output: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(output)?.[1] ?? null;
}
