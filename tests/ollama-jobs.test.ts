import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createJobRunner, explainFailure, type SpawnLike } from "@/lib/ollama-jobs";

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  kill(): boolean {
    this.killed = true;
    this.emit("close", null);
    return true;
  }
  finish(code: number): void {
    this.emit("close", code);
  }
}

function setup() {
  const children: FakeChild[] = [];
  const calls: { command: string; args: string[] }[] = [];
  const spawn: SpawnLike = (command, args) => {
    const child = new FakeChild();
    children.push(child);
    calls.push({ command, args });
    return child;
  };
  const runner = createJobRunner({ spawn, now: () => 1000 });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  return { runner, children, calls, tick };
}

describe("pull jobs", () => {
  it("runs the real command with the model as its own argument", async () => {
    const { runner, calls } = setup();
    const result = runner.startPull("ollama", "gemma3:1b");
    expect(result).toMatchObject({ ok: true });
    expect(calls).toEqual([{ command: "ollama", args: ["pull", "gemma3:1b"] }]);
  });

  it("refuses a bad model name without starting anything", () => {
    const { runner, calls } = setup();
    expect(runner.startPull("ollama", "x; rm -rf /")).toMatchObject({ ok: false, status: 400 });
    expect(calls).toHaveLength(0);
  });

  it("keeps the latest progress and finishes as done", async () => {
    const { runner, children, tick } = setup();
    runner.startPull("ollama", "gemma3:1b");
    children[0]!.stderr.emit("data", Buffer.from("pulling abc123...  45% ▕███ ▏ 1.2 GB/2.6 GB  5.3 MB/s  4m17s\r"));
    await tick();
    const running = runner.get("pull:gemma3:1b")!;
    expect(running.status).toBe("running");
    expect(running.progress).toMatchObject({ percent: 45, etaSeconds: 257 });
    children[0]!.finish(0);
    await tick();
    expect(runner.get("pull:gemma3:1b")).toMatchObject({ status: "done" });
  });

  it("refuses to download the same model twice at once", () => {
    const { runner } = setup();
    runner.startPull("ollama", "gemma3:1b");
    expect(runner.startPull("ollama", "gemma3:1b")).toMatchObject({ ok: false, status: 409 });
  });

  it("can be cancelled, and says so instead of failing", async () => {
    const { runner, children, tick } = setup();
    runner.startPull("ollama", "gemma3:1b");
    expect(runner.cancel("pull:gemma3:1b")).toBe(true);
    await tick();
    expect(children[0]!.killed).toBe(true);
    expect(runner.get("pull:gemma3:1b")).toMatchObject({ status: "cancelled" });
  });

  it("fails with a plain-language reason", async () => {
    const { runner, children, tick } = setup();
    runner.startPull("ollama", "nope:1b");
    children[0]!.stderr.emit("data", Buffer.from("Error: pull model manifest: file does not exist\n"));
    children[0]!.finish(1);
    await tick();
    const job = runner.get("pull:nope:1b")!;
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/does not exist|name/i);
  });

  it("keeps only the last lines of output", async () => {
    const { runner, children, tick } = setup();
    runner.startPull("ollama", "gemma3:1b");
    for (let i = 0; i < 500; i += 1) children[0]!.stdout.emit("data", Buffer.from(`line ${i}\n`));
    await tick();
    const lines = runner.get("pull:gemma3:1b")!.lines;
    expect(lines.length).toBeLessThanOrEqual(200);
    expect(lines.at(-1)).toBe("line 499");
  });

  it("allows a new download once the old one has ended", async () => {
    const { runner, children, tick } = setup();
    runner.startPull("ollama", "gemma3:1b");
    children[0]!.finish(0);
    await tick();
    expect(runner.startPull("ollama", "gemma3:1b")).toMatchObject({ ok: true });
  });
});

describe("step jobs (install, repair)", () => {
  const steps = [
    { command: "winget", args: ["install", "x"] },
    { command: "zstd", args: ["-t", "f"] },
  ];

  it("runs the steps one after another and stops at the first failure", async () => {
    const { runner, children, calls, tick } = setup();
    runner.startSteps("install", "Installing Ollama", steps);
    expect(calls).toHaveLength(1);
    children[0]!.finish(1);
    await tick();
    expect(calls).toHaveLength(1);
    expect(runner.get("install")).toMatchObject({ status: "failed" });
  });

  it("finishes after the last step", async () => {
    const { runner, children, calls, tick } = setup();
    runner.startSteps("install", "Installing Ollama", steps);
    children[0]!.finish(0);
    await tick();
    expect(calls).toHaveLength(2);
    children[1]!.finish(0);
    await tick();
    expect(runner.get("install")).toMatchObject({ status: "done" });
  });

  it("counts an agreed exit code (such as winget's \"already installed\") as success", async () => {
    const { runner, children, tick } = setup();
    runner.startSteps("install", "Installing Ollama", [{ command: "winget", args: [], okExitCodes: [-1978335189] }]);
    children[0]!.finish(-1978335189);
    await tick();
    expect(runner.get("install")).toMatchObject({ status: "done" });
  });

  it("reports a command that cannot start", async () => {
    const runner = createJobRunner({
      spawn: () => {
        const child = new FakeChild();
        queueMicrotask(() => child.emit("error", new Error("spawn winget ENOENT")));
        return child;
      },
      now: () => 1,
    });
    runner.startSteps("install", "Installing Ollama", steps);
    await new Promise((resolve) => setImmediate(resolve));
    const job = runner.get("install")!;
    expect(job.status).toBe("failed");
    expect(job.lines.join("\n")).toMatch(/ENOENT/);
  });
});

describe("explainFailure", () => {
  it.each([
    ["write /root/.ollama/models/blobs/x: no space left on device", /disk is full|free some space/i],
    ["Error: could not connect to ollama app, is it running?", /not running/i],
    ["pull model manifest: file does not exist", /name|exist/i],
    ["dial tcp: lookup registry.ollama.ai: no such host", /internet|connection/i],
    ["model requires more system memory (4.0 GiB) than is available", /memory/i],
    ["pull model manifest: Get \"https://registry\": context deadline exceeded", /internet|connection/i],
  ])("explains %s", (output, expected) => {
    expect(explainFailure([output], 1)).toMatch(expected);
  });

  it("falls back to the exit code with the last line", () => {
    expect(explainFailure(["something odd"], 3)).toMatch(/exit code 3.*something odd/i);
  });
});
