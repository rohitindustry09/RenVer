import { ollamaServerEnv } from "./ollama-env";

export type StartResult = { ok: true; alreadyRunning: boolean } | { ok: false; error: string };
export type StopResult = { ok: true } | { ok: false; error: string };

interface Deps {
  /** The ollama command, or null when it is not installed. */
  binary: () => string | null;
  platform: string;
  /** The address of the Docker bridge on this machine (Linux), if known. */
  bridgeAddress: () => string | null;
  baseEnv: Record<string, string | undefined>;
  isRunning: () => Promise<boolean>;
  /** Starts a program that keeps running after RenVer stops. Returns its process id when known. */
  spawnDetached: (command: string, args: string[], env: Record<string, string>) => number | null;
  killPid: (pid: number) => Promise<void> | void;
  /**
   * Stops every Ollama program by name, including what restarts the server (the Ollama app in the Windows tray or the
   * macOS menu bar), so it does not come straight back.
   */
  killByName: () => Promise<void>;
  warm: (model: string) => Promise<void>;
  defaultModel: () => string | null;
  sleep: (ms: number) => Promise<void>;
  /** How many times to check that it answers, one second apart. */
  attempts?: number;
}

const DEFAULT_ATTEMPTS = 20;
const MAX_STOP_ATTEMPTS = 10;
const POLL_MS = 1000;
/** How long to watch a stopped server for something starting it again. */
const RESPAWN_CHECK_MS = 4000;

/** What starts Ollama again by itself on each system, and how to turn that off. */
function restartedBy(platform: string): string {
  if (platform === "win32") {
    return "The Ollama app in the Windows system tray starts it again: right-click the Ollama icon near the clock, choose Quit Ollama, then press Stop server again. To keep it from starting with Windows, turn Ollama off in Task Manager > Startup apps.";
  }
  if (platform === "darwin") return "The Ollama app in the menu bar starts it again: quit it from its menu-bar icon, then press Stop server again.";
  return "Its system service starts it again. Run: sudo systemctl stop ollama (and sudo systemctl disable ollama to keep it off after a restart).";
}

/**
 * Starts and stops the Ollama server. It is started with `ollama serve` and listens only where containers can reach it
 * (see ollamaServerEnv), never on every network.
 */
export function createServerControl(deps: Deps) {
  let trackedPid: number | null = null;

  async function waitUntilUp(): Promise<boolean> {
    for (let i = 0; i < (deps.attempts ?? DEFAULT_ATTEMPTS); i += 1) {
      if (await deps.isRunning()) return true;
      await deps.sleep(POLL_MS);
    }
    return false;
  }

  async function waitUntilDown(): Promise<boolean> {
    const attempts = Math.min(deps.attempts ?? DEFAULT_ATTEMPTS, MAX_STOP_ATTEMPTS);
    for (let i = 0; i < attempts; i += 1) {
      if (!(await deps.isRunning())) return true;
      await deps.sleep(POLL_MS);
    }
    return false;
  }

  return {
    async start(): Promise<StartResult> {
      if (await deps.isRunning()) return { ok: true, alreadyRunning: true };
      const binary = deps.binary();
      if (!binary) return { ok: false, error: "Ollama is not installed. Install it from the Setup page first." };
      const env = ollamaServerEnv(deps.platform, deps.bridgeAddress(), deps.baseEnv);
      trackedPid = deps.spawnDetached(binary, ["serve"], env);
      if (!(await waitUntilUp())) {
        return { ok: false, error: "Ollama did not start. Run `ollama serve` in a terminal to see why; another program may be using port 11434." };
      }
      const model = deps.defaultModel();
      if (model) void deps.warm(model).catch(() => undefined);
      return { ok: true, alreadyRunning: false };
    },

    /** Stops the server and then checks that it really stopped and stays stopped, instead of assuming it did. */
    async stop(): Promise<StopResult> {
      const pid = trackedPid;
      trackedPid = null;
      if (pid !== null) await Promise.resolve().then(() => deps.killPid(pid)).catch(() => undefined);
      await deps.killByName().catch(() => undefined);
      if (!(await waitUntilDown())) {
        return { ok: false, error: `Ollama is still running. ${restartedBy(deps.platform)} If it runs as another user or as a service, stop it there.` };
      }
      await deps.sleep(RESPAWN_CHECK_MS);
      if (await deps.isRunning()) return { ok: false, error: `Ollama stopped, then started again by itself. ${restartedBy(deps.platform)}` };
      return { ok: true };
    },
  };
}

export type ServerControl = ReturnType<typeof createServerControl>;
