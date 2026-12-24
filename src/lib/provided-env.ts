import type { ProjectConfig } from "./db";

/**
 * Variables RenVer adds to an app's container on every deploy (they are never stored with the app's own variables).
 * Only names are listed here: values, and above all the app's token, are never sent to the browser.
 */
export interface ProvidedVariable {
  name: string;
  source: "Claude" | "Local AI (Ollama)";
  note: string;
  /** The person also set a variable with this name; RenVer's value is the one the app gets. */
  replacesYours: boolean;
}

const CLAUDE = [
  { name: "RENVER_AI_AVAILABLE", note: "Always true while Claude is on for this app." },
  { name: "RENVER_AI_TOKEN", note: "This app's own secret token. Never shown." },
  { name: "RENVER_AI_URL", note: "The private AI address, reachable only from this computer." },
];

const OLLAMA = [
  { name: "OLLAMA_AVAILABLE", note: "Set only when Ollama is running and has a model at deploy time." },
  { name: "OLLAMA_MODEL", note: "The model this app uses." },
  { name: "OLLAMA_URL", note: "The local Ollama address." },
];

export function providedVariables(config: Pick<ProjectConfig, "claude" | "ollama">, ownKeys: readonly string[]): ProvidedVariable[] {
  const own = new Set(ownKeys);
  const from = (source: ProvidedVariable["source"], list: { name: string; note: string }[]): ProvidedVariable[] =>
    list.map((item) => ({ ...item, source, replacesYours: own.has(item.name) }));
  return [
    ...(config.claude?.enabled ? from("Claude", CLAUDE) : []),
    ...(config.ollama?.enabled ? from("Local AI (Ollama)", OLLAMA) : []),
  ];
}
