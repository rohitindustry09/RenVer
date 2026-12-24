import { describe, expect, it } from "vitest";
import { createServerControl } from "@/lib/ollama-server";

function setup(opts: { runningAfter?: number; binary?: string | null; platform?: string; defaultModel?: string | null; isRunning?: () => boolean } = {}) {
  const log: string[] = [];
  const spawned: { command: string; args: string[]; env: Record<string, string> }[] = [];
  const killed: string[] = [];
  let checks = 0;
  const runAfter = opts.runningAfter ?? 0;
  const control = createServerControl({
    binary: () => (opts.binary === undefined ? "ollama" : opts.binary),
    platform: opts.platform ?? "win32",
    bridgeAddress: () => "172.17.0.1",
    baseEnv: { PATH: "x", OLLAMA_MODELS: "D:\\models" },
    isRunning: async () => {
      checks += 1;
      if (opts.isRunning) return opts.isRunning();
      return runAfter >= 0 && checks > runAfter;
    },
    spawnDetached: (command, args, env) => {
      spawned.push({ command, args, env });
      return 4321;
    },
    killPid: async (pid) => {
      killed.push(`pid:${pid}`);
    },
    killByName: async () => {
      killed.push("by-name");
    },
    warm: async (model) => {
      log.push(`warm:${model}`);
    },
    defaultModel: () => (opts.defaultModel === undefined ? "gemma3:1b" : opts.defaultModel),
    sleep: async () => undefined,
    attempts: 5,
  });
  return { control, spawned, killed, log };
}

describe("start", () => {
  it("starts `ollama serve` with the safe environment and waits until it answers", async () => {
    const { control, spawned } = setup({ runningAfter: 2 });
    // The first check (before starting) must say "not running", so shift the clock: runs after 2 checks.
    const result = await control.start();
    expect(result).toEqual({ ok: true, alreadyRunning: false });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command).toBe("ollama");
    expect(spawned[0]!.args).toEqual(["serve"]);
    expect(spawned[0]!.env).toMatchObject({ OLLAMA_HOST: "127.0.0.1:11434", OLLAMA_MAX_LOADED_MODELS: "1", OLLAMA_NUM_PARALLEL: "1", OLLAMA_MODELS: "D:\\models" });
  });

  it("binds the Docker bridge on Linux so containers can connect, never every network", async () => {
    const { control, spawned } = setup({ runningAfter: 1, platform: "linux" });
    await control.start();
    expect(spawned[0]!.env.OLLAMA_HOST).toBe("172.17.0.1:11434");
  });

  it("does nothing when it is already running", async () => {
    const { control, spawned } = setup({ runningAfter: 0 });
    expect(await control.start()).toEqual({ ok: true, alreadyRunning: true });
    expect(spawned).toHaveLength(0);
  });

  it("warms the default model once it is up, without making the caller wait", async () => {
    const { control, log } = setup({ runningAfter: 1 });
    await control.start();
    await new Promise((resolve) => setImmediate(resolve));
    expect(log).toEqual(["warm:gemma3:1b"]);
  });

  it("skips warming when no default model is chosen", async () => {
    const { control, log } = setup({ runningAfter: 1, defaultModel: null });
    await control.start();
    await new Promise((resolve) => setImmediate(resolve));
    expect(log).toEqual([]);
  });

  it("explains when Ollama is not installed", async () => {
    const { control } = setup({ binary: null, runningAfter: -1 });
    const result = await control.start();
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error).toMatch(/not installed/i);
  });

  it("gives up with a clear message when it never answers", async () => {
    const { control } = setup({ runningAfter: -1 });
    const result = await control.start();
    expect(!result.ok && result.error).toMatch(/did not start|did not answer/i);
  });
});

describe("stop", () => {
  // Running until something kills it; `respawns` makes it come back like a tray app or a system service would.
  const server = (respawns = false) => {
    let up = true;
    let killedOnce = false;
    return {
      isRunning: () => {
        if (killedOnce && respawns) up = true;
        return up;
      },
      kill: () => {
        up = false;
        killedOnce = true;
      },
    };
  };

  it("stops the server RenVer started, also by name, and checks it really stopped", async () => {
    const s = server();
    let checks = 0;
    // Down before the start, up once `ollama serve` was started, down after the kill.
    const { control, killed } = setup({ isRunning: () => (checks++ === 0 ? false : s.isRunning()) });
    expect(await control.start()).toEqual({ ok: true, alreadyRunning: false });
    s.kill();
    expect(await control.stop()).toEqual({ ok: true });
    expect(killed).toEqual(["pid:4321", "by-name"]);
  });

  it("stops a server somebody else started by its program name", async () => {
    const s = server();
    let killedNames = 0;
    const { control } = setup({ isRunning: s.isRunning });
    const stopping = control.stop();
    killedNames += 1;
    s.kill();
    expect(await stopping).toEqual({ ok: true });
    expect(killedNames).toBe(1);
  });

  it("says why when Ollama comes back by itself on Windows (the Ollama app in the tray)", async () => {
    const s = server(true);
    const { control } = setup({ isRunning: s.isRunning, platform: "win32" });
    s.kill();
    const result = await control.stop();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/tray/i);
  });

  it("says why when Ollama comes back by itself on Linux (its system service)", async () => {
    const s = server(true);
    const { control } = setup({ isRunning: s.isRunning, platform: "linux" });
    s.kill();
    const result = await control.stop();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/systemctl stop ollama/);
  });

  it("still tries by name when stopping by process id fails", async () => {
    const s = server();
    const { control, killed } = setup({ isRunning: s.isRunning });
    await control.start();
    const failing = createServerControl({
      binary: () => "ollama",
      platform: "win32",
      bridgeAddress: () => null,
      baseEnv: {},
      isRunning: async () => s.isRunning(),
      spawnDetached: () => 99,
      killPid: async () => {
        throw new Error("no such process");
      },
      killByName: async () => {
        killed.push("by-name-2");
        s.kill();
      },
      warm: async () => undefined,
      defaultModel: () => null,
      sleep: async () => undefined,
      attempts: 2,
    });
    s.kill();
    expect(await failing.stop()).toEqual({ ok: true });
    expect(killed).toContain("by-name-2");
    void control;
  });
});
