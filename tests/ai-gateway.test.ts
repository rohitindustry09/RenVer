import { describe, expect, it } from "vitest";
import { AI_GATEWAY_PORT, bearerToken, preAuthorize, createRateLimiter, handleGatewayRequest, hashToken, matchToken, newAppToken, type GatewayDeps } from "@/lib/ai-gateway";

const TOKEN = newAppToken();
const entries = [{ projectId: "p1", hash: hashToken(TOKEN) }];
const SESSION = "448b36f8-879c-4cbe-b10f-6c79a96ded6a";

function deps(over: Partial<GatewayDeps> = {}) {
  const events: string[] = [];
  const asked: { system: string | null; prompt: string }[] = [];
  const d: GatewayDeps = {
    findProject: (token) => matchToken(token, entries),
    allow: () => true,
    claude: { ask: async (system, prompt) => (asked.push({ system, prompt }), { ok: true, text: "from claude", ms: 5 }) },
    fallback: async () => ({ ok: true, text: "from ollama", model: "gemma3:1b" }),
    fallbackModel: () => "gemma3:1b",
    claudeInstalled: () => true,
    record: (event) => events.push(event),
    sessionFor: () => SESSION,
    resetSession: () => undefined,
    ...over,
  };
  return { d, events, asked };
}

const ask = (body: unknown, extra: Partial<Parameters<typeof handleGatewayRequest>[0]> = {}) => ({
  method: "POST",
  path: "/v1/ask",
  authorization: `Bearer ${TOKEN}`,
  origin: null,
  body: typeof body === "string" ? body : JSON.stringify(body),
  ...extra,
});

describe("tokens", () => {
  it("makes long random tokens that start with rva_", () => {
    const a = newAppToken();
    expect(a).toMatch(/^rva_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(newAppToken());
  });

  it("matches a token only against its own hash", () => {
    expect(matchToken(TOKEN, entries)).toBe("p1");
    expect(matchToken(newAppToken(), entries)).toBeNull();
    expect(matchToken("", entries)).toBeNull();
  });

  it("reads a Bearer header", () => {
    expect(bearerToken("Bearer abc")).toBe("abc");
    expect(bearerToken("bearer   abc ")).toBe("abc");
    expect(bearerToken("Basic abc")).toBeNull();
    expect(bearerToken(null)).toBeNull();
  });
});

describe("handleGatewayRequest", () => {
  it("answers with Claude and says where the answer came from", async () => {
    const { d, events, asked } = deps();
    const result = await handleGatewayRequest(ask({ prompt: "hello", system: "Be brief." }), d);
    expect(result).toEqual({ status: 200, body: { ok: true, text: "from claude", source: "claude", model: null } });
    expect(asked).toEqual([{ system: "Be brief.", prompt: "hello" }]);
    expect(events).toEqual(["claude"]);
  });

  it("falls back to the chosen local model when Claude Code fails", async () => {
    const { d, events } = deps({ claude: { ask: async () => ({ ok: false, reason: "failed", error: "Not logged in" }) } });
    const result = await handleGatewayRequest(ask({ prompt: "hello" }), d);
    expect(result).toEqual({ status: 200, body: { ok: true, text: "from ollama", source: "fallback", model: "gemma3:1b" } });
    expect(events).toEqual(["fallback"]);
  });

  it("falls back on a timeout and when Claude Code is busy or missing too", async () => {
    for (const reason of ["timeout", "busy", "missing"] as const) {
      const { d } = deps({ claude: { ask: async () => ({ ok: false, reason, error: "x" }) } });
      expect((await handleGatewayRequest(ask({ prompt: "hi" }), d)).body).toMatchObject({ source: "fallback" });
    }
  });

  it("says no answer was possible when there is no fallback model", async () => {
    const { d, events } = deps({ claude: { ask: async () => ({ ok: false, reason: "failed", error: "Not logged in" }) }, fallbackModel: () => null });
    const result = await handleGatewayRequest(ask({ prompt: "hi" }), d);
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({ ok: false });
    expect(events).toEqual(["failed"]);
  });

  it("says so when both Claude Code and the fallback fail", async () => {
    const { d } = deps({
      claude: { ask: async () => ({ ok: false, reason: "failed", error: "x" }) },
      fallback: async () => ({ ok: false, error: "Ollama is not running." }),
    });
    expect((await handleGatewayRequest(ask({ prompt: "hi" }), d)).status).toBe(503);
  });

  it("refuses a request without a valid token, and never says why in detail", async () => {
    const { d, asked } = deps();
    expect((await handleGatewayRequest(ask({ prompt: "hi" }, { authorization: null }), d)).status).toBe(401);
    expect((await handleGatewayRequest(ask({ prompt: "hi" }, { authorization: `Bearer ${newAppToken()}` }), d)).status).toBe(401);
    expect(asked).toHaveLength(0);
  });

  it("refuses anything sent by a web browser, so no web page can use it", async () => {
    const { d } = deps();
    expect((await handleGatewayRequest(ask({ prompt: "hi" }, { origin: "https://evil.example" }), d)).status).toBe(403);
  });

  it("limits how often one app may ask", async () => {
    const { d } = deps({ allow: () => false });
    expect((await handleGatewayRequest(ask({ prompt: "hi" }), d)).status).toBe(429);
  });

  it("checks the request: JSON, a prompt, and sizes", async () => {
    const { d } = deps();
    expect((await handleGatewayRequest(ask("not json"), d)).status).toBe(400);
    expect((await handleGatewayRequest(ask({}), d)).status).toBe(400);
    expect((await handleGatewayRequest(ask({ prompt: "  " }), d)).status).toBe(400);
    expect((await handleGatewayRequest(ask({ prompt: "x".repeat(200_001) }), d)).status).toBe(413);
    expect((await handleGatewayRequest(ask({ prompt: "hi", system: "x".repeat(8001) }), d)).status).toBe(413);
    expect((await handleGatewayRequest(ask({ prompt: "hi", system: 5 }), d)).status).toBe(400);
  });

  it("tells an app what is available at /v1/health", async () => {
    const { d } = deps();
    const result = await handleGatewayRequest({ method: "GET", path: "/v1/health", authorization: `Bearer ${TOKEN}`, origin: null, body: "" }, d);
    expect(result).toEqual({ status: 200, body: { ok: true, claude: true, fallbackModel: "gemma3:1b" } });
  });

  it("answers 404 for anything else", async () => {
    const { d } = deps();
    expect((await handleGatewayRequest(ask({ prompt: "hi" }, { path: "/v1/other" }), d)).status).toBe(404);
    expect((await handleGatewayRequest(ask({ prompt: "hi" }, { method: "GET" }), d)).status).toBe(404);
  });

  it("passes the app as the queue key, its hang-up signal, and a re-check of its token", async () => {
    let seen: { key?: string; signal?: AbortSignal; stillAllowed?: () => boolean } = {};
    const { d } = deps({ claude: { ask: async (_s, _p, options) => ((seen = options ?? {}), { ok: true, text: "x", ms: 1 }) } });
    const signal = new AbortController().signal;
    await handleGatewayRequest({ ...ask({ prompt: "hi" }), signal }, d);
    expect(seen.key).toBe("p1");
    expect(seen.signal).toBe(signal);
    expect(seen.stillAllowed?.()).toBe(true);
  });

  it("keeps each app in its own conversation", async () => {
    let seen: { session?: { id: string } } = {};
    const { d } = deps({ claude: { ask: async (_s, _p, options) => ((seen = options ?? {}), { ok: true, text: "x", ms: 1 }) } });
    await handleGatewayRequest(ask({ prompt: "hi" }), d);
    expect(seen.session).toEqual({ id: SESSION });
  });

  it("lets an app start a new conversation with POST /v1/reset", async () => {
    const reset: string[] = [];
    const { d, asked } = deps({ resetSession: (projectId) => reset.push(projectId) });
    const response = await handleGatewayRequest(ask("", { path: "/v1/reset" }), d);
    expect(response).toEqual({ status: 200, body: { ok: true } });
    expect(reset).toEqual(["p1"]);
    expect(asked).toEqual([]);
  });

  it("never lets a request without the app's token reset its conversation", async () => {
    const reset: string[] = [];
    const { d } = deps({ resetSession: (projectId) => reset.push(projectId) });
    expect((await handleGatewayRequest(ask("", { path: "/v1/reset", authorization: "Bearer rva_wrong" }), d)).status).toBe(401);
    expect((await handleGatewayRequest(ask("", { path: "/v1/reset", origin: "http://evil.example" }), d)).status).toBe(403);
    expect(reset).toEqual([]);
  });

  it("does not fall back when the app itself hung up", async () => {
    const { d, events } = deps({ claude: { ask: async () => ({ ok: false, reason: "cancelled", error: "x" }) } });
    expect((await handleGatewayRequest(ask({ prompt: "hi" }), d)).status).toBe(499);
    expect(events).toEqual([]);
  });

  it("checks the caller before the body is read", () => {
    const { d } = deps();
    expect(preAuthorize({ authorization: `Bearer ${TOKEN}`, origin: null }, d)).toEqual({ ok: true, projectId: "p1" });
    expect(preAuthorize({ authorization: null, origin: null }, d)).toMatchObject({ ok: false });
    expect(preAuthorize({ authorization: `Bearer ${TOKEN}`, origin: "http://x" }, d)).toMatchObject({ ok: false });
  });

  it("uses a fixed port apart from Ollama's", () => {
    expect(AI_GATEWAY_PORT).not.toBe(11434);
  });
});

describe("createRateLimiter", () => {
  it("allows a number of requests per minute for each app", () => {
    const clock = { t: 0 };
    const limiter = createRateLimiter({ max: 2, windowMs: 60_000, now: () => clock.t });
    expect([limiter.allow("a"), limiter.allow("a"), limiter.allow("a"), limiter.allow("b")]).toEqual([true, true, false, true]);
    clock.t = 60_001;
    expect(limiter.allow("a")).toBe(true);
  });
});
