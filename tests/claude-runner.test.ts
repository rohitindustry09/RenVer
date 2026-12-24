import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { REQUIRED_FLAGS } from "@/lib/claude-cli";
import { createClaudeRunner, type ChildLike } from "@/lib/claude-runner";

interface FakeChild extends ChildLike {
  input: string;
  killed: boolean;
  args: string[];
  options: { cwd: string; env: Record<string, string> };
}

type Script = (child: FakeChild) => void;

function fakeSpawn(script: Script) {
  const children: FakeChild[] = [];
  const spawn = (_command: string, args: string[], options: { cwd: string; env: Record<string, string> }) => {
    const events = new EventEmitter();
    const stdin = new PassThrough();
    const child: FakeChild = Object.assign(events, {
      stdin,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      input: "",
      killed: false,
      args,
      options,
      kill() {
        child.killed = true;
        setImmediate(() => events.emit("close", null));
      },
    }) as unknown as FakeChild;
    stdin.on("data", (chunk: Buffer) => {
      child.input += chunk.toString();
    });
    stdin.on("finish", () => script(child));
    children.push(child);
    return child;
  };
  return { spawn, children };
}

/** The text the app sent, read back from the JSON line on stdin. */
const textOf = (child: FakeChild): string => {
  const content = (JSON.parse(child.input) as { message: { content: { type: string; text?: string }[] } }).message.content;
  return content.find((block) => block.type === "text")?.text ?? "";
};

const answer = (text: string) => (child: FakeChild) => {
  child.stdout.write(JSON.stringify({ type: "result", is_error: false, result: text }));
  setImmediate(() => child.emit("close", 0));
};

const make = (script: Script, extra: Partial<Parameters<typeof createClaudeRunner>[0]> = {}) => {
  const fake = fakeSpawn(script);
  const runner = createClaudeRunner({
    findBinary: () => "C:\\claude.exe",
    spawn: fake.spawn,
    sandboxDir: () => "C:\\renver\\data\\claude-sandbox",
    env: () => ({ PATH: "C:\\bin" }),
    model: () => null,
    flags: async () => new Set(REQUIRED_FLAGS),
    now: () => 0,
    ...extra,
  });
  return { runner, children: fake.children };
};

describe("createClaudeRunner", () => {
  it("sends the prompt on stdin, runs in the empty sandbox folder and returns the answer", async () => {
    const { runner, children } = make(answer("Hello!"));
    const result = await runner.ask("Be brief.", "hello there");
    expect(result).toMatchObject({ ok: true, text: "Hello!" });
    expect(children[0]!.input).toContain("Be brief.");
    expect(children[0]!.input).toContain("hello there");
    expect(children[0]!.args.join(" ")).not.toContain("Be brief.");
    expect(children[0]!.options.cwd).toBe("C:\\renver\\data\\claude-sandbox");
    expect(children[0]!.args).not.toContain("hello there");
  });

  it("says Claude Code is missing without starting anything", async () => {
    const { runner, children } = make(answer("x"), { findBinary: () => null });
    expect(await runner.ask(null, "hi")).toMatchObject({ ok: false, reason: "missing" });
    expect(children).toHaveLength(0);
  });

  it("reports Claude Code's own error, such as a missing login", async () => {
    const { runner } = make((child) => {
      child.stdout.write(JSON.stringify({ type: "result", is_error: true, result: "Not logged in · Please run /login" }));
      setImmediate(() => child.emit("close", 1));
    });
    expect(await runner.ask(null, "hi")).toEqual({ ok: false, reason: "failed", error: "Not logged in · Please run /login" });
  });

  it("reports a crash with an unreadable output as a failure", async () => {
    const { runner } = make((child) => {
      child.stderr.write("error: unknown option '--restricted'");
      setImmediate(() => child.emit("close", 1));
    });
    const result = await runner.ask(null, "hi");
    expect(result).toMatchObject({ ok: false, reason: "failed" });
    if (!result.ok) expect(result.error).toMatch(/unknown option/);
  });

  it("stops Claude Code when it takes too long", async () => {
    const { runner, children } = make(() => undefined, { timeoutMs: 20 });
    expect(await runner.ask(null, "hi")).toMatchObject({ ok: false, reason: "timeout" });
    expect(children[0]!.killed).toBe(true);
  });

  it("stops Claude Code when it prints far too much", async () => {
    const { runner, children } = make((child) => child.stdout.write("x".repeat(64)), { maxOutputBytes: 16 });
    expect(await runner.ask(null, "hi")).toMatchObject({ ok: false, reason: "failed" });
    expect(children[0]!.killed).toBe(true);
  });

  it("runs only a few at a time and turns away work beyond its queue", async () => {
    const pending: FakeChild[] = [];
    const { runner } = make((child) => pending.push(child), { maxConcurrent: 1, maxQueue: 1 });
    const first = runner.ask(null, "one");
    const second = runner.ask(null, "two");
    expect(await runner.ask(null, "three")).toMatchObject({ ok: false, reason: "busy" });
    await new Promise((r) => setImmediate(r));
    expect(pending).toHaveLength(1);
    answer("1")(pending[0]!);
    expect(await first).toMatchObject({ ok: true, text: "1" });
    await new Promise((r) => setTimeout(r, 5));
    answer("2")(pending[1]!);
    expect(await second).toMatchObject({ ok: true, text: "2" });
  });

  it("refuses to run a Claude Code too old to be locked down, and says how to update it", async () => {
    const { runner, children } = make(answer("x"), { flags: async () => new Set(["--tools"]) });
    const result = await runner.ask(null, "hi");
    expect(result).toMatchObject({ ok: false, reason: "failed" });
    if (!result.ok) expect(result.error).toMatch(/claude update/);
    expect(children).toHaveLength(0);
  });

  it("passes the chosen model as an argument", async () => {
    const { runner, children } = make(answer("ok"), { model: () => "haiku" });
    await runner.ask(null, "hi");
    expect(children[0]!.args).toEqual(expect.arrayContaining(["--model", "haiku"]));
  });

  it("lets one app have only a few requests running or waiting, so it cannot crowd out the others", async () => {
    const pending: FakeChild[] = [];
    const { runner } = make((child) => pending.push(child), { maxConcurrent: 1, maxQueue: 10, maxPerKey: 2 });
    const a1 = runner.ask(null, "1", { key: "a" });
    const a2 = runner.ask(null, "2", { key: "a" });
    expect(await runner.ask(null, "3", { key: "a" })).toMatchObject({ reason: "busy" });
    const b1 = runner.ask(null, "4", { key: "b" });
    await new Promise((r) => setImmediate(r));
    for (const text of ["1", "2", "4"]) {
      await new Promise((r) => setTimeout(r, 5));
      answer(text)(pending.at(-1)!);
    }
    expect((await Promise.all([a1, a2, b1])).every((r) => r.ok)).toBe(true);
  });

  it("turns a request away when it waited too long for a place", async () => {
    const pending: FakeChild[] = [];
    const { runner } = make((child) => pending.push(child), { maxConcurrent: 1, queueWaitMs: 10 });
    const first = runner.ask(null, "one");
    expect(await runner.ask(null, "two")).toMatchObject({ reason: "busy" });
    await new Promise((r) => setImmediate(r));
    answer("1")(pending[0]!);
    await first;
  });

  it("drops a waiting request when the app hangs up, and stops a running one", async () => {
    const pending: FakeChild[] = [];
    const { runner } = make((child) => pending.push(child), { maxConcurrent: 1 });
    const running = new AbortController();
    const waiting = new AbortController();
    const first = runner.ask(null, "one", { signal: running.signal });
    const second = runner.ask(null, "two", { signal: waiting.signal });
    waiting.abort();
    expect(await second).toMatchObject({ reason: "cancelled" });
    await new Promise((r) => setImmediate(r));
    running.abort();
    expect(await first).toMatchObject({ reason: "cancelled" });
    expect(pending[0]!.killed).toBe(true);
  });

  it("never runs a request from an app switched off while it waited", async () => {
    const { runner, children } = make(answer("x"));
    expect(await runner.ask(null, "hi", { stillAllowed: () => false })).toMatchObject({ reason: "cancelled" });
    expect(children).toHaveLength(0);
  });

  it("gives up on a program that ignores the stop request, so its place is not lost for good", async () => {
    const { runner, children } = make(() => undefined, { timeoutMs: 10, killGraceMs: 10, maxConcurrent: 1 });
    // A child whose kill() does nothing.
    const stuck = runner.ask(null, "hi");
    await new Promise((r) => setImmediate(r));
    children[0]!.kill = () => undefined;
    expect(await stuck).toMatchObject({ reason: "timeout" });
    expect(runner.load()).toEqual({ active: 0, waiting: 0 });
  });

  it("keeps characters that are split across output chunks intact", async () => {
    const { runner } = make((child) => {
      const bytes = Buffer.from(JSON.stringify({ type: "result", is_error: false, result: "नमस्ते 👋" }));
      child.stdout.write(bytes.subarray(0, 50));
      child.stdout.write(bytes.subarray(50));
      setImmediate(() => child.emit("close", 0));
    });
    expect(await runner.ask(null, "hi")).toMatchObject({ ok: true, text: "नमस्ते 👋" });
  });
});

describe("one conversation per app", () => {
  const ID = "448b36f8-879c-4cbe-b10f-6c79a96ded6a";
  const known = new Set<string>();
  // Behaves like Claude Code: --resume of an unknown session fails, --session-id creates it.
  const sessionAware = (child: FakeChild) => {
    const resumeAt = child.args.indexOf("--resume");
    const startAt = child.args.indexOf("--session-id");
    if (resumeAt >= 0 && !known.has(child.args[resumeAt + 1]!)) {
      child.stderr.write(`No conversation found with session ID: ${child.args[resumeAt + 1]}`);
      setImmediate(() => child.emit("close", 1));
      return;
    }
    if (startAt >= 0) known.add(child.args[startAt + 1]!);
    answer("ok")(child);
  };

  it("starts the app's session when it does not exist yet, then resumes it", async () => {
    known.clear();
    const { runner, children } = make(sessionAware);
    expect(await runner.ask(null, "first", { key: "a", session: { id: ID } })).toMatchObject({ ok: true });
    expect(await runner.ask(null, "second", { key: "a", session: { id: ID } })).toMatchObject({ ok: true });
    const flagsUsed = children.map((c) => (c.args.includes("--resume") ? "resume" : c.args.includes("--session-id") ? "start" : "none"));
    expect(flagsUsed).toEqual(["resume", "start", "resume"]);
    expect(children.every((c) => !c.args.includes("--no-session-persistence"))).toBe(true);
  });

  it("resumes an existing session straight away", async () => {
    known.clear();
    known.add(ID);
    const { runner, children } = make(sessionAware);
    expect(await runner.ask(null, "hi", { key: "a", session: { id: ID } })).toMatchObject({ ok: true });
    expect(children).toHaveLength(1);
    expect(children[0]!.args).toContain("--resume");
  });

  it("saves nothing for a request without a session, such as the panel's test", async () => {
    const { runner, children } = make(answer("ok"));
    await runner.ask(null, "hi");
    expect(children[0]!.args).toContain("--no-session-persistence");
  });

  it("answers one request at a time in a conversation, in order", async () => {
    known.clear();
    known.add(ID);
    const pending: FakeChild[] = [];
    const { runner } = make((child) => pending.push(child), { maxConcurrent: 2 });
    const first = runner.ask(null, "one", { key: "a", session: { id: ID } });
    const second = runner.ask(null, "two", { key: "a", session: { id: ID } });
    await new Promise((r) => setTimeout(r, 5));
    expect(pending).toHaveLength(1);
    expect(textOf(pending[0]!)).toBe("one");
    answer("1")(pending[0]!);
    expect(await first).toMatchObject({ ok: true, text: "1" });
    await new Promise((r) => setTimeout(r, 5));
    expect(pending).toHaveLength(2);
    expect(textOf(pending[1]!)).toBe("two");
    answer("2")(pending[1]!);
    expect(await second).toMatchObject({ ok: true, text: "2" });
  });

  it("still lets two different apps run at the same time", async () => {
    const pending: FakeChild[] = [];
    const { runner } = make((child) => pending.push(child), { maxConcurrent: 2 });
    const a = runner.ask(null, "a", { key: "a", session: { id: ID } });
    const b = runner.ask(null, "b", { key: "b", session: { id: "11111111-2222-4333-8444-555555555555" } });
    await new Promise((r) => setTimeout(r, 5));
    expect(pending).toHaveLength(2);
    pending.forEach((child) => answer("x")(child));
    await Promise.all([a, b]);
  });

  it("lets a request waiting behind its app's earlier one leave when the app hangs up", async () => {
    const pending: FakeChild[] = [];
    const { runner } = make((child) => pending.push(child), { maxConcurrent: 2 });
    const first = runner.ask(null, "one", { key: "a", session: { id: ID } });
    const gone = new AbortController();
    const second = runner.ask(null, "two", { key: "a", session: { id: ID }, signal: gone.signal });
    gone.abort();
    expect(await second).toMatchObject({ reason: "cancelled" });
    await new Promise((r) => setTimeout(r, 5));
    answer("1")(pending[0]!);
    await first;
    const third = runner.ask(null, "three", { key: "a", session: { id: ID } });
    await new Promise((r) => setTimeout(r, 5));
    answer("3")(pending.at(-1)!);
    expect(await third).toMatchObject({ ok: true, text: "3" });
  });

  it("runs each app in its own folder", async () => {
    const { runner, children } = make(answer("ok"), { sandboxDir: (key) => `C:\\sandbox\\${key || "test"}` });
    await runner.ask(null, "hi", { key: "p1", session: { id: ID } });
    expect(children[0]!.options.cwd).toBe("C:\\sandbox\\p1");
  });
});

describe("pictures and PDFs", () => {
  it("sends them to Claude Code on stdin with the request, never as files or arguments", async () => {
    const { runner, children } = make(answer("Red"));
    const data = "iVBORw0KGgo=";
    const result = await runner.ask(null, "What colour?", { attachments: [{ type: "image/png", data }] });
    expect(result).toMatchObject({ ok: true, text: "Red" });
    const content = (JSON.parse(children[0]!.input) as { message: { content: { type: string }[] } }).message.content;
    expect(content.map((block) => block.type)).toEqual(["image", "text"]);
    expect(children[0]!.args.join(" ")).not.toContain(data);
  });
});

