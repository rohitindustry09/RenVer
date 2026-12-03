import { createPullParser, stripAnsi, type PullUpdate } from "./ollama-parse";
import { validateModelName } from "./ollama-names";

export type JobStatus = "running" | "done" | "failed" | "cancelled";

export interface OllamaJob {
  id: string;
  kind: "install" | "repair" | "pull";
  label: string;
  model: string | null;
  status: JobStatus;
  /** The latest download progress, for pulls. */
  progress: PullUpdate | null;
  /** The last lines of output. */
  lines: string[];
  /** Why it failed, in plain words. */
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface JobStep {
  command: string;
  args: string[];
  /** Exit codes that still count as success (winget uses one for "already installed"). */
  okExitCodes?: readonly number[];
}

export type StartResult = { ok: true; id: string } | { ok: false; error: string; status: number };

interface ChildLike {
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
  on(event: "close", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  kill(): boolean;
}

export type SpawnLike = (command: string, args: string[]) => ChildLike;

interface Deps {
  spawn: SpawnLike;
  now: () => number;
}

const MAX_LINES = 200;
const MAX_FINISHED_JOBS = 20;

const FAILURE_HINTS: readonly (readonly [RegExp, string])[] = [
  [/no space left|not enough space|disk full/i, "The disk is full. Free some space and try again."],
  [/more system memory|out of memory|insufficient memory/i, "Not enough free memory for this model. Close other programs or choose a smaller model."],
  [/could not connect|connection refused|is it running/i, "Ollama is not running. Start it on the Local AI page first."],
  [/manifest.*(not exist|not found)|file does not exist|pull access denied/i, "That model name does not exist. Check the spelling and the tag."],
  [/no such host|timeout|deadline exceeded|tls|network is unreachable|connection reset|EOF/i, "The internet connection failed. Check it and try again; a download resumes where it stopped."],
];

/** Turns the output of a failed command into one sentence a person can act on. */
export function explainFailure(lines: readonly string[], exitCode: number | null): string {
  const text = lines.join("\n");
  for (const [pattern, message] of FAILURE_HINTS) if (pattern.test(text)) return message;
  const last = [...lines].reverse().find((line) => line.trim()) ?? "no output";
  return `The command failed (exit code ${exitCode ?? "unknown"}): ${last.slice(0, 200)}`;
}

const globalJobs = globalThis as typeof globalThis & { __renverOllamaJobs?: Map<string, OllamaJob> };

/** Runs installs and model downloads in the background. State lives on the server so a reloaded page can pick it up. */
export function createJobRunner(deps: Deps, store?: Map<string, OllamaJob>) {
  const jobs = store ?? new Map<string, OllamaJob>();
  const killers = new Map<string, () => void>();

  const update = (id: string, patch: Partial<OllamaJob>): void => {
    const current = jobs.get(id);
    if (current) jobs.set(id, { ...current, ...patch });
  };

  const addLine = (id: string, raw: string): void => {
    const line = stripAnsi(raw).trim();
    const current = jobs.get(id);
    if (!line || !current) return;
    update(id, { lines: [...current.lines, line].slice(-MAX_LINES) });
  };

  function prune(): void {
    const finished = [...jobs.values()].filter((job) => job.status !== "running").sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
    for (const job of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_JOBS))) jobs.delete(job.id);
  }

  function runStep(id: string, step: JobStep, pull: boolean): Promise<number> {
    return new Promise((resolve) => {
      const parser = pull ? createPullParser() : null;
      let pending = "";
      const onProgress = (updates: PullUpdate[]): void => {
        for (const progress of updates) {
          update(id, { progress });
          addLine(id, progress.text);
        }
      };
      const feed = (chunk: Buffer): void => {
        const text = chunk.toString("utf8");
        if (parser) return onProgress(parser.feed(text));
        pending += text;
        const parts = pending.split(/\r?\n|\r/);
        pending = parts.pop() ?? "";
        parts.forEach((part) => addLine(id, part));
      };
      const child = deps.spawn(step.command, step.args);
      killers.set(id, () => child.kill());
      child.stdout?.on("data", feed);
      child.stderr?.on("data", feed);
      child.on("error", (error) => {
        addLine(id, `Could not run ${step.command}: ${error.message}`);
        resolve(1);
      });
      child.on("close", (code) => {
        if (parser) onProgress(parser.flush());
        else addLine(id, pending);
        resolve(code ?? 1);
      });
    });
  }

  async function run(id: string, steps: readonly JobStep[], pull: boolean): Promise<void> {
    let lastCode = 0;
    for (const step of steps) {
      lastCode = await runStep(id, step, pull);
      if (lastCode !== 0 && step.okExitCodes?.includes(lastCode)) lastCode = 0;
      if (jobs.get(id)?.status === "cancelled") return;
      if (lastCode !== 0) break;
    }
    killers.delete(id);
    const job = jobs.get(id);
    if (!job || job.status === "cancelled") return;
    update(id, lastCode === 0 ? { status: "done", finishedAt: deps.now() } : { status: "failed", finishedAt: deps.now(), error: explainFailure(job.lines, lastCode) });
    prune();
  }

  function begin(id: string, kind: OllamaJob["kind"], label: string, model: string | null, steps: readonly JobStep[]): StartResult {
    if (jobs.get(id)?.status === "running") return { ok: false, error: `${label} is already in progress.`, status: 409 };
    jobs.set(id, { id, kind, label, model, status: "running", progress: null, lines: [], error: null, startedAt: deps.now(), finishedAt: null });
    void run(id, steps, kind === "pull").catch((error: unknown) => {
      update(id, { status: "failed", finishedAt: deps.now(), error: error instanceof Error ? error.message : String(error) });
    });
    return { ok: true, id };
  }

  return {
    startPull(command: string, modelInput: string): StartResult {
      const name = validateModelName(modelInput);
      if (!name.ok) return { ok: false, error: name.error, status: 400 };
      return begin(`pull:${name.value}`, "pull", `Downloading ${name.value}`, name.value, [{ command, args: ["pull", name.value] }]);
    },

    startSteps(id: "install" | "repair", label: string, steps: readonly JobStep[]): StartResult {
      return begin(id, id, label, null, steps);
    },

    get: (id: string): OllamaJob | undefined => jobs.get(id),

    list: (): OllamaJob[] => [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt),

    cancel(id: string): boolean {
      const job = jobs.get(id);
      if (!job || job.status !== "running") return false;
      update(id, { status: "cancelled", finishedAt: deps.now() });
      killers.get(id)?.();
      killers.delete(id);
      return true;
    },
  };
}

/** The runner the app uses, shared across requests. */
export function sharedJobStore(): Map<string, OllamaJob> {
  globalJobs.__renverOllamaJobs ??= new Map();
  return globalJobs.__renverOllamaJobs;
}

export type JobRunner = ReturnType<typeof createJobRunner>;
