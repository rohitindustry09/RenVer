import { describe, expect, it } from "vitest";
import { isLocalAiRequest, isOpenAiStatusRequest } from "@/lib/ollama-access";
import { hostGatewayArgs, ollamaProjectEnv, ollamaServerEnv } from "@/lib/ollama-env";
import { SUGGESTED_MODELS, memoryFit } from "@/lib/ollama-models";
import { validateModelName } from "@/lib/ollama-names";

describe("the suggested models", () => {
  it("lists the small ones first", () => {
    expect(SUGGESTED_MODELS.slice(0, 4).map((m) => m.name)).toEqual(["gemma3:270m", "gemma3:1b", "qwen2.5:0.5b", "llama3.2:1b"]);
  });

  it("only suggests names the pull command will accept", () => {
    for (const model of SUGGESTED_MODELS) expect(validateModelName(model.name).ok).toBe(true);
  });

  it("says how much memory each one needs", () => {
    for (const model of SUGGESTED_MODELS) {
      expect(model.ramMb).toBeGreaterThan(0);
      expect(model.diskMb).toBeGreaterThan(0);
    }
  });
});

describe("memoryFit", () => {
  const total = 8192;
  it("fits when there is room to spare", () => {
    expect(memoryFit(1500, 6000, total).state).toBe("fits");
  });

  it("is tight when the machine is big enough but too little is free right now", () => {
    const fit = memoryFit(1500, 700, total);
    expect(fit.state).toBe("tight");
    expect(fit.message).toMatch(/close|free/i);
  });

  it("will not fit when the machine itself is too small", () => {
    const fit = memoryFit(9000, 7000, total);
    expect(fit.state).toBe("too-big");
    expect(fit.message).toMatch(/smaller|not fit/i);
  });
});

describe("ollamaServerEnv", () => {
  it("keeps one model loaded, one request at a time, for an hour", () => {
    const env = ollamaServerEnv("win32", null, {});
    expect(env).toMatchObject({ OLLAMA_MAX_LOADED_MODELS: "1", OLLAMA_NUM_PARALLEL: "1", OLLAMA_KEEP_ALIVE: "1h" });
  });

  it("listens only on this machine on Windows and macOS (Docker Desktop reaches it through host.docker.internal)", () => {
    expect(ollamaServerEnv("win32", null, {}).OLLAMA_HOST).toBe("127.0.0.1:11434");
    expect(ollamaServerEnv("darwin", null, {}).OLLAMA_HOST).toBe("127.0.0.1:11434");
  });

  it("listens on the Docker bridge address on Linux, where containers cannot reach 127.0.0.1", () => {
    expect(ollamaServerEnv("linux", "172.18.0.1", {}).OLLAMA_HOST).toBe("172.18.0.1:11434");
    expect(ollamaServerEnv("linux", null, {}).OLLAMA_HOST).toBe("172.17.0.1:11434");
  });

  it("never opens the port to every network, even when the machine's own settings say so", () => {
    for (const platform of ["win32", "darwin", "linux"]) {
      const env = ollamaServerEnv(platform, null, { OLLAMA_HOST: "0.0.0.0:11434" });
      expect(env.OLLAMA_HOST).not.toMatch(/^0\.0\.0\.0|^\[?::\]?/);
    }
  });

  it("keeps the person's own settings that do not matter for safety, such as where models are stored", () => {
    expect(ollamaServerEnv("win32", null, { OLLAMA_MODELS: "D:\\models", PATH: "x" })).toMatchObject({ OLLAMA_MODELS: "D:\\models", PATH: "x" });
  });
});

describe("ollamaProjectEnv", () => {
  const ready = { enabled: true, projectModel: null, defaultModel: "gemma3:1b", installed: true, running: true };

  it("gives a project the address, the model and a flag when everything is ready", () => {
    expect(ollamaProjectEnv(ready)).toEqual({
      OLLAMA_URL: "http://host.docker.internal:11434",
      OLLAMA_MODEL: "gemma3:1b",
      OLLAMA_AVAILABLE: "true",
    });
  });

  it("prefers the project's own model over the default", () => {
    expect(ollamaProjectEnv({ ...ready, projectModel: "llama3.2:1b" }).OLLAMA_MODEL).toBe("llama3.2:1b");
  });

  it.each([
    ["the toggle is off", { enabled: false }],
    ["Ollama is not installed", { installed: false }],
    ["the server is not running", { running: false }],
    ["no model is chosen anywhere", { defaultModel: null }],
  ])("adds nothing when %s", (_why, change) => {
    expect(ollamaProjectEnv({ ...ready, ...change })).toEqual({});
  });
});

describe("isLocalAiRequest (who may read /api/ai/status without signing in)", () => {
  const headers = (entries: Record<string, string>) => new Headers(entries);

  it.each(["host.docker.internal:3000", "127.0.0.1:3000", "localhost:3000", "[::1]:3000", "172.17.0.1:3000", "192.168.65.254:3000", "10.0.0.5:3000"])(
    "allows a direct request to %s",
    (host) => {
      expect(isLocalAiRequest(headers({ host }))).toBe(true);
    },
  );

  it.each(["panel.example.com", "8.8.8.8:3000", "evil.localhost.example.com", "172.32.0.1:3000", ""])("refuses the host %j", (host) => {
    expect(isLocalAiRequest(headers(host ? { host } : {}))).toBe(false);
  });

  it.each(["x-forwarded-for", "x-real-ip"])("refuses a public address in %s", (name) => {
    expect(isLocalAiRequest(headers({ host: "127.0.0.1:3000", [name]: "203.0.113.9" }))).toBe(false);
  });

  it("refuses when any address in the chain is public, so a spoofed local one cannot hide it", () => {
    expect(isLocalAiRequest(headers({ host: "127.0.0.1:3000", "x-forwarded-for": "127.0.0.1, 203.0.113.9" }))).toBe(false);
    expect(isLocalAiRequest(headers({ host: "127.0.0.1:3000", "x-forwarded-for": "203.0.113.9, 127.0.0.1" }))).toBe(false);
  });

  it.each(["cf-connecting-ip", "true-client-ip", "forwarded"])("refuses %s, which only a proxy or tunnel adds", (name) => {
    expect(isLocalAiRequest(headers({ host: "127.0.0.1:3000", [name]: "127.0.0.1" }))).toBe(false);
  });

  it("refuses a forwarded host that is a public name", () => {
    expect(isLocalAiRequest(headers({ host: "127.0.0.1:3000", "x-forwarded-host": "panel.example.com" }))).toBe(false);
  });

  // Next.js adds these itself to every direct connection, so they must not count as a proxy.
  it.each(["::ffff:127.0.0.1", "127.0.0.1", "::1", "172.17.0.2", "::ffff:192.168.65.1", "fe80::1", "fd12::5"])(
    "accepts the address %s that Next.js records for a direct connection",
    (address) => {
      expect(isLocalAiRequest(headers({ host: "host.docker.internal:3000", "x-forwarded-for": address, "x-forwarded-host": "host.docker.internal:3000" }))).toBe(true);
    },
  );
});

describe("hostGatewayArgs", () => {
  it("lets containers on Linux reach the machine as host.docker.internal", () => {
    expect(hostGatewayArgs("linux")).toEqual(["--add-host", "host.docker.internal:host-gateway"]);
  });

  it("adds nothing on Windows and macOS, where Docker Desktop already provides the name", () => {
    expect(hostGatewayArgs("win32")).toEqual([]);
    expect(hostGatewayArgs("darwin")).toEqual([]);
  });
});

describe("isOpenAiStatusRequest (the status endpoint's access rule)", () => {
  const headers = (entries: Record<string, string>) => new Headers(entries);

  it("lets a container read the status without signing in", () => {
    expect(isOpenAiStatusRequest("GET", "/api/ai/status", headers({ host: "host.docker.internal:3000" }))).toBe(true);
    expect(isOpenAiStatusRequest("GET", "/api/ai/status", headers({ host: "127.0.0.1:3000" }))).toBe(true);
  });

  it("does not open anything else", () => {
    expect(isOpenAiStatusRequest("GET", "/api/ai", headers({ host: "localhost:3000" }))).toBe(false);
    expect(isOpenAiStatusRequest("GET", "/api/ai/status/x", headers({ host: "localhost:3000" }))).toBe(false);
    expect(isOpenAiStatusRequest("POST", "/api/ai/status", headers({ host: "localhost:3000" }))).toBe(false);
    expect(isOpenAiStatusRequest("DELETE", "/api/ai/models", headers({ host: "localhost:3000" }))).toBe(false);
  });

  it("refuses requests that came through a proxy or a tunnel, or by a public name", () => {
    expect(isOpenAiStatusRequest("GET", "/api/ai/status", headers({ host: "localhost:3000", "x-forwarded-for": "8.8.8.8" }))).toBe(false);
    expect(isOpenAiStatusRequest("GET", "/api/ai/status", headers({ host: "panel.example.com" }))).toBe(false);
    expect(isOpenAiStatusRequest("GET", "/api/ai/status", headers({ host: "abc.trycloudflare.com", "cf-connecting-ip": "1.2.3.4" }))).toBe(false);
    expect(isOpenAiStatusRequest("GET", "/api/ai/status", headers({}))).toBe(false);
  });
});
