import { parseTags, type InstalledModel } from "./ollama-parse";

export type VersionResult = { running: true; version: string; baseUrl: string } | { running: false };
export type ChatResult = { ok: true; reply: string; ms: number } | { ok: false; error: string };

interface Deps {
  fetch: typeof fetch;
  /** Where to look for the server, in order (on Linux the Docker bridge address comes before this machine). */
  baseUrls: () => string[];
  now: () => number;
  /** The limit for quick calls. A chat may take longer, see CHAT_TIMEOUT_MS. */
  timeoutMs?: number;
}

const QUICK_TIMEOUT_MS = 2000;
/** A model on a computer without a graphics card can need a while for its first answer. */
const CHAT_TIMEOUT_MS = 120_000;
/** A full answer, not a test, may be long. */
const COMPLETE_TIMEOUT_MS = 300_000;
const KEEP_ALIVE = "1h";
/** The test asks for a few words only. */
const TEST_REPLY_TOKENS = 24;

const trimError = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 200);

/** Talks to the Ollama server over its HTTP API. Everything has a time limit and nothing here throws. */
export function createOllamaClient(deps: Deps) {
  const quick = deps.timeoutMs ?? QUICK_TIMEOUT_MS;

  async function json(url: string, init: RequestInit | undefined, timeoutMs: number): Promise<{ status: number; body: unknown } | null> {
    try {
      const response = await deps.fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      return { status: response.status, body: await response.json().catch(() => null) };
    } catch {
      return null;
    }
  }

  async function version(): Promise<VersionResult> {
    for (const baseUrl of deps.baseUrls()) {
      const answer = await json(`${baseUrl}/api/version`, undefined, quick);
      const found = (answer?.body as { version?: unknown } | null)?.version;
      if (answer && answer.status === 200 && typeof found === "string") return { running: true, version: found, baseUrl };
    }
    return { running: false };
  }

  const post = (baseUrl: string, path: string, body: unknown, timeoutMs: number) =>
    json(`${baseUrl}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, timeoutMs);

  return {
    version,

    async models(): Promise<InstalledModel[]> {
      const server = await version();
      if (!server.running) return [];
      const answer = await json(`${server.baseUrl}/api/tags`, undefined, quick);
      return answer?.status === 200 ? parseTags(answer.body) : [];
    },

    /** One tiny question, to prove a model answers and to see how long it takes. */
    async chat(model: string, prompt: string): Promise<ChatResult> {
      const server = await version();
      if (!server.running) return { ok: false, error: "Ollama is not running. Start it first." };
      const started = deps.now();
      const answer = await post(
        server.baseUrl,
        "/api/chat",
        { model, messages: [{ role: "user", content: prompt }], stream: false, keep_alive: KEEP_ALIVE, options: { num_predict: TEST_REPLY_TOKENS } },
        CHAT_TIMEOUT_MS,
      );
      if (!answer) return { ok: false, error: "The model took too long to answer. Big models are slow on a computer without a graphics card." };
      const said = (answer.body as { error?: unknown; message?: { content?: unknown } } | null) ?? {};
      if (answer.status !== 200) {
        if (answer.status === 404 || (typeof said.error === "string" && /not found/i.test(said.error))) return { ok: false, error: `The model ${model} is not installed.` };
        return { ok: false, error: typeof said.error === "string" ? trimError(said.error) : `Ollama answered with an error (${answer.status}).` };
      }
      const reply = typeof said.message?.content === "string" ? said.message.content.trim() : "";
      return { ok: true, reply, ms: deps.now() - started };
    },

    /** A full answer for an app (the fallback when Claude Code cannot answer). Optional instructions go in as the system message. */
    async complete(model: string, system: string | null, prompt: string): Promise<ChatResult> {
      const server = await version();
      if (!server.running) return { ok: false, error: "Ollama is not running." };
      const started = deps.now();
      const messages = [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }];
      const answer = await post(server.baseUrl, "/api/chat", { model, messages, stream: false, keep_alive: KEEP_ALIVE }, COMPLETE_TIMEOUT_MS);
      if (!answer) return { ok: false, error: "The local model took too long to answer." };
      const said = (answer.body as { error?: unknown; message?: { content?: unknown } } | null) ?? {};
      if (answer.status !== 200) return { ok: false, error: typeof said.error === "string" ? trimError(said.error) : `Ollama answered with an error (${answer.status}).` };
      return { ok: true, reply: typeof said.message?.content === "string" ? said.message.content : "", ms: deps.now() - started };
    },

    /** Loads a model into memory and keeps it there, so the first real request is not slow. Never throws. */
    async warm(model: string): Promise<void> {
      const server = await version();
      if (!server.running) return;
      await post(server.baseUrl, "/api/generate", { model, prompt: "", stream: false, keep_alive: KEEP_ALIVE }, CHAT_TIMEOUT_MS);
    },
  };
}

export type OllamaClient = ReturnType<typeof createOllamaClient>;
