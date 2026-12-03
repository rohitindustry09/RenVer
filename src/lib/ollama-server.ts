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
  killPid: (pid: number) => void;
  /** Last resort for a server RenVer did not start: stop it by program name. */
  killByName: () => Promise<void>;
  warm: (model: string) => Promise<void>;
  defaultModel: () => string | null;
  sleep: (ms: number) => Promise<void>;
  /** How many times to check that it answers, one second apart. */
  attempts?: number;
}

const DEFAULT_ATTEMPTS = 20;
const POLL_MS = 1000;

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

    async stop(): Promise<StopResult> {
      try {
        if (trackedPid !== null) deps.killPid(trackedPid);
        else await deps.killByName();
        trackedPid = null;
        return { ok: true };
      } catch (error) {
        return { ok: false, error: `Could not stop Ollama: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
}

export type ServerControl = ReturnType<typeof createServerControl>;
