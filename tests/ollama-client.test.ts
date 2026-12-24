import { describe, expect, it } from "vitest";
import { createOllamaClient } from "@/lib/ollama-client";

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function fakeFetch(routes: Record<string, { status?: number; body?: unknown; fail?: boolean }>) {
  const calls: Call[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    const route = routes[url];
    if (!route || route.fail) throw new Error("connection refused");
    return new Response(JSON.stringify(route.body ?? {}), { status: route.status ?? 200 });
  }) as typeof fetch;
  return { impl, calls };
}

const make = (routes: Record<string, { status?: number; body?: unknown; fail?: boolean }>, baseUrls = ["http://127.0.0.1:11434"], clock = { t: 0 }) => {
  const f = fakeFetch(routes);
  return { client: createOllamaClient({ fetch: f.impl, baseUrls: () => baseUrls, now: () => clock.t, timeoutMs: 1000 }), calls: f.calls, clock };
};

describe("version", () => {
  it("says it is running, with the version and the address that answered", async () => {
    const { client } = make({ "http://127.0.0.1:11434/api/version": { body: { version: "0.40.19" } } });
    expect(await client.version()).toEqual({ running: true, version: "0.40.19", baseUrl: "http://127.0.0.1:11434" });
  });

  it("tries each address in turn (on Linux, the Docker bridge and then this machine)", async () => {
    const urls = ["http://172.17.0.1:11434", "http://127.0.0.1:11434"];
    const { client, calls } = make({ "http://127.0.0.1:11434/api/version": { body: { version: "0.5.0" } } }, urls);
    expect(await client.version()).toMatchObject({ running: true, baseUrl: "http://127.0.0.1:11434" });
    expect(calls.map((c) => c.url)).toEqual(["http://172.17.0.1:11434/api/version", "http://127.0.0.1:11434/api/version"]);
  });

  it("says it is not running when nothing answers or the answer is not Ollama's", async () => {
    expect(await make({}).client.version()).toEqual({ running: false });
    expect(await make({ "http://127.0.0.1:11434/api/version": { body: { nope: 1 } } }).client.version()).toEqual({ running: false });
  });
});

describe("models", () => {
  it("lists the models of the running server", async () => {
    const { client } = make({
      "http://127.0.0.1:11434/api/version": { body: { version: "0.5.0" } },
      "http://127.0.0.1:11434/api/tags": { body: { models: [{ name: "gemma3:1b", size: 806067407, digest: "97558784bdc9aaaa", modified_at: "now" }] } },
    });
    expect(await client.models()).toEqual([{ name: "gemma3:1b", id: "97558784bdc9", sizeBytes: 806067407, modified: "now" }]);
  });

  it("gives an empty list when the server is not running", async () => {
    expect(await make({}).client.models()).toEqual([]);
  });
});

describe("chat", () => {
  const routes = { "http://127.0.0.1:11434/api/version": { body: { version: "0.5.0" } } };

  it("sends one tiny question that stays loaded, and reports the reply and how long it took", async () => {
    const clock = { t: 1000 };
    const f = fakeFetch({ ...routes, "http://127.0.0.1:11434/api/chat": { body: { message: { content: "Hello there!" } } } });
    const client = createOllamaClient({
      fetch: (async (...args: Parameters<typeof fetch>) => {
        clock.t += 750;
        return f.impl(...args);
      }) as typeof fetch,
      baseUrls: () => ["http://127.0.0.1:11434"],
      now: () => clock.t,
      timeoutMs: 1000,
    });
    const result = await client.chat("gemma3:1b", "Say hello");
    expect(result).toMatchObject({ ok: true, reply: "Hello there!" });
    expect(result.ok && result.ms).toBeGreaterThanOrEqual(750);
    const sent = f.calls.find((c) => c.url.endsWith("/api/chat"))!;
    expect(sent.method).toBe("POST");
    expect(sent.body).toMatchObject({ model: "gemma3:1b", stream: false, keep_alive: "1h" });
    expect((sent.body as { options: { num_predict: number } }).options.num_predict).toBeLessThanOrEqual(64);
  });

  it("explains a model that is not installed", async () => {
    const { client } = make({ ...routes, "http://127.0.0.1:11434/api/chat": { status: 404, body: { error: "model 'nope' not found" } } });
    const result = await client.chat("nope", "hi");
    expect(result).toEqual({ ok: false, error: "The model nope is not installed." });
  });

  it("passes on what Ollama said for other errors, and says when it is not running", async () => {
    const odd = await make({ ...routes, "http://127.0.0.1:11434/api/chat": { status: 500, body: { error: "model requires more system memory (4.0 GiB) than is available (1.2 GiB)" } } }).client.chat("big", "hi");
    expect(odd.ok === false && odd.error).toMatch(/more system memory/);
    const down = await make({}).client.chat("x", "hi");
    expect(down.ok === false && down.error).toMatch(/not running/i);
  });
});

describe("warm", () => {
  it("loads a model into memory for an hour without asking it anything", async () => {
    const { client, calls } = make({
      "http://127.0.0.1:11434/api/version": { body: { version: "0.5.0" } },
      "http://127.0.0.1:11434/api/generate": { body: {} },
    });
    await client.warm("gemma3:1b");
    const sent = calls.find((c) => c.url.endsWith("/api/generate"))!;
    expect(sent.body).toMatchObject({ model: "gemma3:1b", prompt: "", keep_alive: "1h", stream: false });
  });

  it("never throws, even when nothing answers", async () => {
    await expect(make({}).client.warm("x")).resolves.toBeUndefined();
  });
});

describe("complete", () => {
  const up = { "http://127.0.0.1:11434/api/version": { body: { version: "0.5.0" } } };

  it("sends the instructions as a system message and returns the whole answer, with no length cap", async () => {
    const { client, calls } = make({ ...up, "http://127.0.0.1:11434/api/chat": { body: { message: { content: "A long answer." } } } });
    expect(await client.complete("gemma3:1b", "Be brief.", "hello")).toMatchObject({ ok: true, reply: "A long answer." });
    const chat = calls.find((c) => c.url.endsWith("/api/chat"))!.body as { messages: unknown[]; options?: unknown };
    expect(chat.messages).toEqual([{ role: "system", content: "Be brief." }, { role: "user", content: "hello" }]);
    expect(chat.options).toBeUndefined();
  });

  it("leaves out the system message when there are no instructions", async () => {
    const { client, calls } = make({ ...up, "http://127.0.0.1:11434/api/chat": { body: { message: { content: "ok" } } } });
    await client.complete("m", null, "hi");
    expect((calls.find((c) => c.url.endsWith("/api/chat"))!.body as { messages: unknown[] }).messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("reports Ollama being down or answering with an error", async () => {
    expect(await make({}).client.complete("m", null, "hi")).toEqual({ ok: false, error: "Ollama is not running." });
    const { client } = make({ ...up, "http://127.0.0.1:11434/api/chat": { status: 500, body: { error: "out of memory" } } });
    expect(await client.complete("m", null, "hi")).toEqual({ ok: false, error: "out of memory" });
  });
});
