import type { Readable, Writable } from "node:stream";
import { claudeInput, lockedClaudeArgs, missingRequiredFlags, parseClaudeOutput, sessionProblem, type Attachment, type ClaudeModel, type SessionArgs } from "./claude-cli";

/** The parts of a child process the runner uses, so tests can stand in for it. */
export interface ChildLike {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  on(event: "close", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): void;
}

export type AskResult =
  | { ok: true; text: string; ms: number }
  | { ok: false; reason: "missing" | "busy" | "timeout" | "failed" | "cancelled"; error: string };

export interface AskOptions {
  /** Who is asking (the app), so one app cannot take every place in the line. */
  key?: string;
  /** Aborted when the app hangs up: a waiting request leaves the line, a running one is stopped. */
  signal?: AbortSignal;
  /** Asked again when the request's turn comes; false (the app was switched off meanwhile) means it never runs. */
  stillAllowed?: () => boolean;
  /**
   * The app's own conversation. Claude Code resumes it (or starts it, the first time), so it remembers the app's earlier
   * requests. Requests in one conversation run one at a time, in order. Without it nothing is saved.
   */
  session?: { id: string };
  /** Pictures and PDFs sent with the request (already checked by the gateway). */
  attachments?: readonly Attachment[];
}

interface Deps {
  /** The claude program, or null when it is not installed. */
  findBinary: () => string | null;
  /** Starts a program with an argument list (never a shell). */
  spawn: (command: string, args: string[], options: { cwd: string; env: Record<string, string> }) => ChildLike;
  /** An empty folder (one per app) that is the program's working folder, so it never starts inside a project. */
  sandboxDir: (key: string) => string;
  env: () => Record<string, string>;
  model: () => ClaudeModel | null;
  /** The flags this Claude Code version knows (from `claude --help`), or null when that could not be read. */
  flags: (binary: string) => Promise<ReadonlySet<string> | null>;
  now: () => number;
  timeoutMs?: number;
  maxOutputBytes?: number;
  maxConcurrent?: number;
  maxQueue?: number;
  /** How many requests one app may have running or waiting at once. */
  maxPerKey?: number;
  /** How long a request may wait for a free place before it is turned away. */
  queueWaitMs?: number;
  /** After a stop request, how long to wait for the program to end before giving up on it. */
  killGraceMs?: number;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_OUTPUT = 2 * 1024 * 1024;
const DEFAULT_CONCURRENT = 2;
const DEFAULT_QUEUE = 20;
const DEFAULT_PER_KEY = 3;
const DEFAULT_QUEUE_WAIT_MS = 60_000;
const DEFAULT_KILL_GRACE_MS = 5000;
const MAX_STDERR_CHARS = 200;

const shorten = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, MAX_STDERR_CHARS);
const BUSY: AskResult = { ok: false, reason: "busy", error: "Too many AI requests are waiting. Try again shortly." };
const CANCELLED: AskResult = { ok: false, reason: "cancelled", error: "The app stopped waiting for the answer." };

interface Waiter {
  start: () => void;
  give: (result: AskResult) => void;
}

type RunResult = { result: AskResult; sessionMissing: boolean };

/** Waits for the previous request in the same conversation, unless the app hangs up or it takes too long. */
function waitForTurn(previous: Promise<void>, signal: AbortSignal | undefined, waitMs: number): Promise<true | AskResult> {
  if (signal?.aborted) return Promise.resolve(CANCELLED);
  return new Promise((resolve) => {
    const done = (value: true | AskResult) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => done(CANCELLED);
    const timer = setTimeout(() => done(BUSY), waitMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    void previous.then(() => done(true));
  });
}

/**
 * Runs Claude Code once per request, locked down (see lockedClaudeArgs). With a session it resumes the app's own
 * conversation; without one it saves nothing. A few run at a time, a limited number wait (with a limit per app and a
 * time limit), every run has a time and output limit, and a request the app gave up on is dropped. Nothing here throws.
 */
export function createClaudeRunner(deps: Deps) {
  const limit = deps.maxConcurrent ?? DEFAULT_CONCURRENT;
  const queueLimit = deps.maxQueue ?? DEFAULT_QUEUE;
  const perKeyLimit = deps.maxPerKey ?? DEFAULT_PER_KEY;
  let active = 0;
  const waiting: Waiter[] = [];
  const perKey = new Map<string, number>();
  /** The last request in line for each conversation; the next one waits for it. */
  const conversationTails = new Map<string, Promise<void>>();

  const release = (): void => {
    active -= 1;
    const next = waiting.shift();
    if (next) {
      active += 1;
      next.start();
    }
  };

  /** Resolves true when a place is free, or a result when the request must not run. */
  function acquire(signal: AbortSignal | undefined): Promise<true | AskResult> {
    if (active < limit) {
      active += 1;
      return Promise.resolve(true);
    }
    if (waiting.length >= queueLimit) return Promise.resolve(BUSY);
    return new Promise((resolve) => {
      const waiter: Waiter = {
        start: () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(true);
        },
        give: (result) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          const at = waiting.indexOf(waiter);
          if (at >= 0) waiting.splice(at, 1);
          resolve(result);
        },
      };
      const onAbort = () => waiter.give(CANCELLED);
      const timer = setTimeout(() => waiter.give(BUSY), deps.queueWaitMs ?? DEFAULT_QUEUE_WAIT_MS);
      signal?.addEventListener("abort", onAbort, { once: true });
      waiting.push(waiter);
    });
  }

  interface RunInput {
    binary: string;
    flags: ReadonlySet<string>;
    input: string;
    signal: AbortSignal | undefined;
    key: string;
    session: SessionArgs | undefined;
  }

  function runOnce(run: RunInput): Promise<RunResult> {
    const { binary, flags, input, signal } = run;
    const started = deps.now();
    const maxOutput = deps.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
    return new Promise((resolve) => {
      let settled = false;
      let stdout = "";
      let stderr = "";
      let outcome: AskResult | null = null;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: AskResult, sessionMissing = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(graceTimer);
        signal?.removeEventListener("abort", onAbort);
        resolve({ result, sessionMissing });
      };

      let child: ChildLike;
      try {
        child = deps.spawn(binary, lockedClaudeArgs({ model: deps.model(), flags, session: run.session }), { cwd: deps.sandboxDir(run.key), env: deps.env() });
      } catch (error) {
        finish({ ok: false, reason: "failed", error: `Could not start Claude Code: ${error instanceof Error ? error.message : String(error)}` });
        return;
      }
      // Stop it; if it does not end in time, give up on it anyway so its place is never lost for good.
      const stopWith = (result: AskResult) => {
        if (outcome) return;
        outcome = result;
        child.kill();
        graceTimer = setTimeout(() => {
          child.kill("SIGKILL");
          child.stdout.destroy();
          child.stderr.destroy();
          finish(result);
        }, deps.killGraceMs ?? DEFAULT_KILL_GRACE_MS);
      };
      const onAbort = () => stopWith(CANCELLED);
      const timer = setTimeout(() => stopWith({ ok: false, reason: "timeout", error: "Claude Code took too long to answer." }), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      signal?.addEventListener("abort", onAbort, { once: true });

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
        if (stdout.length > maxOutput) stopWith({ ok: false, reason: "failed", error: "Claude Code printed far more than an answer, so it was stopped." });
      });
      child.stderr.on("data", (chunk: string) => {
        if (stderr.length < MAX_STDERR_CHARS * 4) stderr += chunk;
      });
      child.on("error", (error) => finish({ ok: false, reason: "failed", error: `Could not start Claude Code: ${error.message}` }));
      child.on("close", (code) => {
        if (outcome) return finish(outcome);
        const parsed = parseClaudeOutput(stdout);
        if (parsed.ok && code === 0) return finish({ ok: true, text: parsed.text, ms: deps.now() - started });
        const error = parsed.ok ? `Claude Code stopped with code ${code}.` : stdout.trim() ? parsed.error : shorten(stderr) || parsed.error;
        finish({ ok: false, reason: "failed", error }, run.session?.resume === true && sessionProblem(`${stdout}\n${stderr}`) === "missing");
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(input);
    });
  }

  /** Puts a request at the end of its conversation's line. done() lets the next one go, even if this one never ran. */
  function takeTurn(sessionId: string): { previous: Promise<void>; done: () => void } {
    const previous = conversationTails.get(sessionId) ?? Promise.resolve();
    let done: () => void = () => undefined;
    const mine = new Promise<void>((resolve) => {
      done = resolve;
    });
    const tail = previous.then(() => mine);
    conversationTails.set(sessionId, tail);
    return {
      previous,
      done: () => {
        done();
        if (conversationTails.get(sessionId) === tail) conversationTails.delete(sessionId);
      },
    };
  }

  /** Resumes the conversation; if Claude Code has no such session yet, starts it under the same id. */
  async function answerIn(run: RunInput, sessionId: string | undefined): Promise<AskResult> {
    if (!sessionId) return (await runOnce(run)).result;
    const resumed = await runOnce({ ...run, session: { id: sessionId, resume: true } });
    if (!resumed.sessionMissing || run.signal?.aborted) return resumed.result;
    return (await runOnce({ ...run, session: { id: sessionId, resume: false } })).result;
  }

  return {
    async ask(system: string | null, prompt: string, options: AskOptions = {}): Promise<AskResult> {
      const binary = deps.findBinary();
      if (!binary) return { ok: false, reason: "missing", error: "Claude Code is not installed on this computer." };
      const flags = await deps.flags(binary);
      if (!flags) return { ok: false, reason: "failed", error: "Could not read what this Claude Code version supports." };
      const missing = missingRequiredFlags(flags);
      if (missing.length > 0) return { ok: false, reason: "failed", error: `This Claude Code is too old to lock down (it lacks ${missing.join(", ")}). Update it with: claude update` };
      if (options.signal?.aborted) return CANCELLED;

      const key = options.key ?? "";
      if ((perKey.get(key) ?? 0) >= perKeyLimit) return BUSY;
      perKey.set(key, (perKey.get(key) ?? 0) + 1);
      const turn = options.session ? takeTurn(options.session.id) : null;
      try {
        if (turn) {
          const ready = await waitForTurn(turn.previous, options.signal, deps.queueWaitMs ?? DEFAULT_QUEUE_WAIT_MS);
          if (ready !== true) return ready;
        }
        const slot = await acquire(options.signal);
        if (slot !== true) return slot;
        try {
          if (options.signal?.aborted || (options.stillAllowed && !options.stillAllowed())) return CANCELLED;
          return await answerIn({ binary, flags, input: claudeInput(system, prompt, options.attachments ?? []), signal: options.signal, key, session: undefined }, options.session?.id);
        } finally {
          release();
        }
      } finally {
        turn?.done();
        const left = (perKey.get(key) ?? 1) - 1;
        if (left > 0) perKey.set(key, left);
        else perKey.delete(key);
      }
    },

    load(): { active: number; waiting: number } {
      return { active, waiting: waiting.length };
    },
  };
}

export type ClaudeRunner = ReturnType<typeof createClaudeRunner>;
