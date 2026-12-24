import net from "node:net";

export const OLLAMA_PORT = 11434;
/** How a project's container reaches Ollama on the host. */
export const CONTAINER_OLLAMA_URL = `http://host.docker.internal:${OLLAMA_PORT}`;

/** Docker's default bridge gateway: the address containers use to reach the host on Linux. */
const DEFAULT_BRIDGE_ADDRESS = "172.17.0.1";
const LOOPBACK = "127.0.0.1";
const KEEP_ALIVE = "1h";

/** Where Ollama (and RenVer's AI gateway) listen. Never every network: that would put them on the internet. */
export function bindAddress(platform: string, bridgeAddress: string | null): string {
  if (platform !== "linux") return LOOPBACK;
  return bridgeAddress && net.isIPv4(bridgeAddress) && bridgeAddress !== "0.0.0.0" ? bridgeAddress : DEFAULT_BRIDGE_ADDRESS;
}

/**
 * The environment `ollama serve` is started with: one model loaded at a time, one request at a time, kept in memory for an
 * hour, and listening only where containers can reach it (this machine on Windows and macOS, the Docker bridge on Linux).
 * The person's other settings, such as where models are stored, are kept; an OLLAMA_HOST of theirs is replaced on purpose.
 */
export function ollamaServerEnv(platform: string, bridgeAddress: string | null, base: Record<string, string | undefined>): Record<string, string> {
  const kept = Object.fromEntries(Object.entries(base).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return {
    ...kept,
    OLLAMA_HOST: `${bindAddress(platform, bridgeAddress)}:${OLLAMA_PORT}`,
    OLLAMA_MAX_LOADED_MODELS: "1",
    OLLAMA_NUM_PARALLEL: "1",
    OLLAMA_KEEP_ALIVE: KEEP_ALIVE,
  };
}

export interface ProjectAiInput {
  enabled: boolean;
  /** The model chosen for this project, or null to follow the default. */
  projectModel: string | null;
  defaultModel: string | null;
  installed: boolean;
  running: boolean;
}

/**
 * What a project's container is told about local AI. Only when it is switched on and Ollama is installed, running and has
 * a model to offer; otherwise nothing, so an app can simply check `if (process.env.OLLAMA_URL)`.
 */
export function ollamaProjectEnv(input: ProjectAiInput): Record<string, string> {
  const model = input.projectModel ?? input.defaultModel;
  if (!input.enabled || !input.installed || !input.running || !model) return {};
  return { OLLAMA_URL: CONTAINER_OLLAMA_URL, OLLAMA_MODEL: model, OLLAMA_AVAILABLE: "true" };
}

/** On Linux a container does not know host.docker.internal unless it is told; Docker Desktop provides it everywhere else. */
export function hostGatewayArgs(platform: string): string[] {
  return platform === "linux" ? ["--add-host", "host.docker.internal:host-gateway"] : [];
}
