import { spawn } from "node:child_process";
import net from "node:net";
import { config } from "./config";
import { explainBuildFailure } from "./build-failure";
import { parseDockerStats, type ContainerStats } from "./docker-stats";
import { getLimits } from "./runtime-settings";
import { isReservedEnvKey } from "./validate";

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEALTH_INTERVAL_MS = 2000;
const HEALTH_REQUEST_TIMEOUT_MS = 3000;

export type LineHandler = (line: string) => void;

const BUILD_TIMEOUT_MS = 20 * 60 * 1000;
/** How many of the last build log lines are examined when a build fails. */
const BUILD_LOG_TAIL = 200;
const COMMAND_TIMEOUT_MS = 2 * 60 * 1000;
const PIDS_LIMIT = "512";
/** Containers keep only what common images (nginx, node) need to start and bind ports. */
const KEPT_CAPABILITIES = ["CHOWN", "SETUID", "SETGID", "NET_BIND_SERVICE"];

function validEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => ENV_KEY_PATTERN.test(key) && !isReservedEnvKey(key)),
  );
}

function runStreaming(
  args: string[],
  opts: {
    cwd?: string;
    env?: Record<string, string>;
    onLine?: LineHandler;
    timeoutMs?: number;
  },
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      opts.onLine?.(`docker ${args[0]} timed out after ${Math.round((opts.timeoutMs ?? COMMAND_TIMEOUT_MS) / 1000)}s`);
      child.kill();
    }, opts.timeoutMs ?? COMMAND_TIMEOUT_MS);
    let pending = "";
    const feed = (chunk: Buffer) => {
      pending += chunk.toString("utf8");
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      lines.forEach((line) => opts.onLine?.(line));
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (pending) opts.onLine?.(pending);
      resolve(code ?? 1);
    });
  });
}

export async function dockerBuild(opts: {
  contextDir: string;
  tag: string;
  buildEnv: Record<string, string>;
  /** A clean build: nothing from earlier builds is reused and the base image is fetched again. */
  isClean?: boolean;
  onLine: LineHandler;
}): Promise<void> {
  const env = validEnv(opts.buildEnv);
  const args = ["build", ...(opts.isClean ? ["--no-cache", "--pull"] : []), "-t", opts.tag, ...Object.keys(env).flatMap((k) => ["--build-arg", k]), "."];
  // The last part of the log is kept, to tell the person why it failed when the reason is a known one.
  const tail: string[] = [];
  const code = await runStreaming(args, {
    cwd: opts.contextDir,
    env,
    onLine: (line) => {
      tail.push(line);
      if (tail.length > BUILD_LOG_TAIL) tail.shift();
      opts.onLine(line);
    },
    timeoutMs: BUILD_TIMEOUT_MS,
  });
  if (code !== 0) {
    const hint = explainBuildFailure(tail);
    if (hint) opts.onLine(`What happened: ${hint}`);
    throw new Error(`docker build failed (exit ${code})${hint ? `. ${hint}` : ""}`);
  }
}

export async function dockerRun(opts: {
  name: string;
  tag: string;
  hostPort: number;
  containerPort: number;
  projectId: string;
  runtimeEnv: Record<string, string>;
  /** Memory and CPU for this container. Defaults to the global limits. */
  limits?: { memory: string; cpus: string };
  /** The Docker network to start on: the app's own (see network-names.ts). */
  network?: string;
  /** Named volumes to mount, so these folders keep their files across deploys. */
  volumes?: { name: string; path: string }[];
  /** DNS servers for this container instead of the server's own. */
  dns?: string[];
  /** Capabilities kept on top of the usual few, for images that set up their own files as root (see wordpress-env.ts). */
  extraCapabilities?: readonly string[];
  onLine: LineHandler;
}): Promise<void> {
  const env = validEnv(opts.runtimeEnv);
  const limits = opts.limits ?? getLimits();
  const args = [
    "run", "-d",
    "--name", opts.name,
    "--label", `renver.project=${opts.projectId}`,
    "--restart", "unless-stopped",
    "--log-opt", "max-size=10m", "--log-opt", "max-file=3",
    "--memory", limits.memory,
    "--memory-swap", limits.memory,
    "--cpus", limits.cpus,
    "--pids-limit", PIDS_LIMIT,
    "--network", opts.network ?? APP_NETWORK,
    "--security-opt", "no-new-privileges",
    "--cap-drop", "ALL",
    ...[...KEPT_CAPABILITIES, ...(opts.extraCapabilities ?? [])].flatMap((cap) => ["--cap-add", cap]),
    ...(opts.volumes ?? []).flatMap((v) => ["-v", `${v.name}:${v.path}`]),
    ...(opts.dns ?? []).flatMap((server) => ["--dns", server]),
    "-p", `${config.publishApps ? "0.0.0.0" : "127.0.0.1"}:${opts.hostPort}:${opts.containerPort}`,
    ...Object.keys(env).flatMap((k) => ["-e", k]),
    opts.tag,
  ];
  const code = await runStreaming(args, { env, onLine: opts.onLine });
  if (code !== 0) throw new Error(`docker run failed (exit ${code})`);
}

/** Changes the limits of a container that is already running, without restarting it. */
export async function dockerUpdateLimits(name: string, memory: string, cpus: string): Promise<void> {
  // Swap is set equal to memory so lowering the limit is accepted and an app that goes over is stopped, not slowed.
  const code = await runStreaming(["update", "--memory", memory, "--memory-swap", memory, "--cpus", cpus, name], {
    timeoutMs: EXEC_TIMEOUT_MS,
  });
  if (code !== 0) throw new Error(`docker update failed for ${name} (exit ${code})`);
}

/** The shared network earlier versions put every app and database on. New containers get their own (network-names.ts). */
export const APP_NETWORK = "renver";
const DATABASE_MEMORY = "1g";
const DB_READY_INTERVAL_MS = 2000;
const DB_READY_TIMEOUT_MS = 3 * 60 * 1000;
const EXEC_TIMEOUT_MS = 30 * 1000;
const IMAGE_PULL_TIMEOUT_MS = 10 * 60 * 1000;

export async function ensureNetwork(name: string = APP_NETWORK): Promise<void> {
  if ((await runStreaming(["network", "inspect", name], {})) === 0) return;
  const code = await runStreaming(["network", "create", name], {});
  if (code !== 0) throw new Error(`Could not create the "${name}" Docker network.`);
}

/** Puts a container on a network as well. True when it is on it afterwards (including when it already was). */
export async function dockerNetworkConnect(network: string, container: string): Promise<boolean> {
  const lines: string[] = [];
  const code = await runStreaming(["network", "connect", network, container], { onLine: (l) => lines.push(l), timeoutMs: EXEC_TIMEOUT_MS });
  return code === 0 || lines.some((l) => /already exists|already connected/i.test(l));
}

/** Takes a container off a network. Quiet when it was not on it. */
export async function dockerNetworkDisconnect(network: string, container: string): Promise<void> {
  await runStreaming(["network", "disconnect", network, container], { timeoutMs: EXEC_TIMEOUT_MS });
}

export async function dockerRemoveNetwork(name: string): Promise<void> {
  await runStreaming(["network", "rm", name], { timeoutMs: EXEC_TIMEOUT_MS });
}

export async function dockerRunDatabase(opts: {
  name: string;
  image: string;
  volume: string;
  dataDir: string;
  databaseId: string;
  env: Record<string, string>;
  /** The Docker network to start on: the database's own. */
  network?: string;
  onLine: LineHandler;
}): Promise<void> {
  const env = validEnv(opts.env);
  const args = [
    "run", "-d",
    "--name", opts.name,
    "--label", "renver.kind=database",
    "--label", `renver.database=${opts.databaseId}`,
    "--restart", "unless-stopped",
    "--log-opt", "max-size=10m", "--log-opt", "max-file=3",
    "--memory", DATABASE_MEMORY,
    "--pids-limit", PIDS_LIMIT,
    "--network", opts.network ?? APP_NETWORK,
    "-v", `${opts.volume}:${opts.dataDir}`,
    ...Object.keys(env).flatMap((k) => ["-e", k]),
    opts.image,
  ];
  const code = await runStreaming(args, { env, onLine: opts.onLine, timeoutMs: IMAGE_PULL_TIMEOUT_MS });
  if (code !== 0) throw new Error(`docker run failed (exit ${code})`);
}

export async function dockerExec(container: string, command: string[]): Promise<number> {
  return runStreaming(["exec", container, ...command], { timeoutMs: EXEC_TIMEOUT_MS });
}

/** Resolves once the probe command succeeds inside the container; rejects after the timeout. */
export async function waitForProbe(container: string, probe: string[]): Promise<void> {
  const deadline = Date.now() + DB_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if ((await dockerExec(container, probe).catch(() => 1)) === 0) return;
    await new Promise((r) => setTimeout(r, DB_READY_INTERVAL_MS));
  }
  throw new Error("The database did not become ready in time.");
}

export async function dockerStart(name: string): Promise<void> {
  const code = await runStreaming(["start", name], { timeoutMs: EXEC_TIMEOUT_MS });
  if (code !== 0) throw new Error(`docker start failed for ${name} (exit ${code})`);
}

/** What `docker diff` reports for a running container: one line per added (A), changed (C) or deleted (D) path. */
export async function dockerDiff(container: string): Promise<string[]> {
  const lines: string[] = [];
  await runStreaming(["diff", container], { onLine: (line) => line.trim() && lines.push(line.trim()) });
  return lines;
}

/** The names of every Docker volume that exists. */
export async function dockerVolumeNames(): Promise<Set<string>> {
  const names = new Set<string>();
  await runStreaming(["volume", "ls", "--format", "{{.Name}}"], { onLine: (line) => line.trim() && names.add(line.trim()) });
  return names;
}

/** Copies the contents of a folder in a container to a folder on this machine. Returns docker's exit code. */
export function dockerCopyOut(container: string, containerPath: string, hostDir: string): Promise<number> {
  return runStreaming(["cp", `${container}:${containerPath}/.`, hostDir], {});
}

/** Copies the contents of a folder on this machine into a folder in a container. Returns docker's exit code. */
export function dockerCopyIn(hostDir: string, container: string, containerPath: string): Promise<number> {
  return runStreaming(["cp", `${hostDir}/.`, `${container}:${containerPath}`], {});
}

export async function dockerRemoveVolume(name: string): Promise<void> {
  await runStreaming(["volume", "rm", "-f", name], {});
}

/** Names of running containers carrying a label, used to reconcile stored status with reality. */
export async function runningContainerNames(label: string): Promise<string[]> {
  const names: string[] = [];
  const code = await runStreaming(["ps", "--filter", `label=${label}`, "--format", "{{.Names}}"], {
    onLine: (line) => line.trim() && names.push(line.trim()),
    timeoutMs: EXEC_TIMEOUT_MS,
  });
  if (code !== 0) throw new Error("Could not list containers.");
  return names;
}

/** Whether Docker has a container with this name (running or not). */
export async function dockerContainerExists(name: string): Promise<boolean> {
  return (await runStreaming(["container", "inspect", name], { timeoutMs: EXEC_TIMEOUT_MS })) === 0;
}

export async function dockerStop(name: string): Promise<void> {
  const code = await runStreaming(["stop", "--time", "15", name], { timeoutMs: EXEC_TIMEOUT_MS });
  if (code !== 0) throw new Error(`docker stop failed for ${name} (exit ${code})`);
}

export async function dockerRestart(name: string): Promise<void> {
  const code = await runStreaming(["restart", "--time", "15", name], { timeoutMs: EXEC_TIMEOUT_MS });
  if (code !== 0) throw new Error(`docker restart failed for ${name} (exit ${code})`);
}

/** The last lines the app wrote, oldest first, with its normal and error output together. */
export async function dockerLogsTail(name: string, lines: number): Promise<string[]> {
  const out: string[] = [];
  const code = await runStreaming(["logs", "--tail", String(lines), "--timestamps", name], {
    onLine: (line) => out.push(line),
    timeoutMs: EXEC_TIMEOUT_MS,
  });
  if (code !== 0) throw new Error("Could not read the app's logs.");
  return out;
}

/** Current CPU and memory use of a running container, or null if it cannot be read. */
export async function dockerStats(name: string): Promise<ContainerStats | null> {
  let parsed: ContainerStats | null = null;
  const code = await runStreaming(["stats", "--no-stream", "--format", "{{.CPUPerc}}|{{.MemUsage}}", name], {
    onLine: (line) => {
      parsed ??= parseDockerStats(line);
    },
    timeoutMs: EXEC_TIMEOUT_MS,
  });
  return code === 0 ? parsed : null;
}

export async function dockerRemove(name: string): Promise<void> {
  await runStreaming(["rm", "-f", "-v", name], {});
}

const BUILD_CACHE_KEEP = "168h";
const PRUNE_TIMEOUT_MS = 5 * 60 * 1000;

/** Frees build cache older than a week. Recent cache is kept so the next deploy of the same app stays fast. */
export async function dockerPruneBuildCache(): Promise<void> {
  await runStreaming(["builder", "prune", "--force", "--filter", `until=${BUILD_CACHE_KEEP}`], { timeoutMs: PRUNE_TIMEOUT_MS });
}

export async function dockerRemoveImage(tag: string): Promise<void> {
  await runStreaming(["rmi", tag], {});
}

export async function containerLogs(name: string, onLine: LineHandler): Promise<void> {
  await runStreaming(["logs", "--tail", "40", name], { onLine });
}

export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(port, "127.0.0.1");
  });
}

/** Resolves once the app answers any HTTP request; rejects after the timeout. */
export async function waitHealthy(port: number, timeoutMs = config.healthTimeoutMs): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      // Any answer means it is up. Redirects are not followed: a site may redirect to its own public address, which is not reachable from here.
      await fetch(`http://127.0.0.1:${port}/`, { redirect: "manual", signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS) });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, HEALTH_INTERVAL_MS));
    }
  }
  throw new Error(`App did not respond on port ${port} within ${Math.round(timeoutMs / 1000)}s`);
}
