/** Reading what Ollama prints (and what its HTTP API answers). Pure: text in, plain objects out. */

export interface InstalledModel {
  name: string;
  /** Short id (the first 12 characters of the digest). */
  id: string;
  sizeBytes: number;
  /** "26 hours ago" from the list, or an ISO time from the API. */
  modified: string;
}

export type PullPhase = "manifest" | "pulling" | "verifying" | "writing" | "success" | "other";

export interface PullUpdate {
  phase: PullPhase;
  /** The line as text, without codes. */
  text: string;
  percent?: number;
  completedBytes?: number;
  totalBytes?: number;
  speedBytesPerSec?: number;
  etaSeconds?: number;
}

const UNIT: Record<string, number> = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
// Colours, cursor moves and "erase line" codes that a terminal program prints.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const SPINNER = /^[⠀-⣿]\s*/;

export const stripAnsi = (text: string): string => text.replace(ANSI, "");

/** "1.2 GB" becomes 1_200_000_000. Ollama counts in thousands, not 1024s. */
function bytesOf(amount: string): number | undefined {
  const match = /^([\d.]+)\s*([KMGT]?B)$/i.exec(amount.trim());
  const unit = match ? UNIT[match[2]!.toUpperCase()] : undefined;
  return match && unit ? Math.round(Number(match[1]) * unit) : undefined;
}

/** "4m17s" becomes 257, "1h2m3s" 3723. */
function secondsOf(text: string): number | undefined {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(text.trim());
  if (!match || text.trim() === "") return undefined;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}

export function parseVersion(text: string): string | null {
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(text)?.[1] ?? null;
}

/** The table `ollama list` prints: NAME  ID  SIZE  MODIFIED, columns separated by two or more spaces. */
export function parseOllamaList(text: string): InstalledModel[] {
  const lines = text.split(/\r?\n/);
  const header = lines.findIndex((line) => /^NAME\s+ID\s+SIZE\s+MODIFIED/i.test(line.trim()));
  if (header < 0) return [];
  return lines.slice(header + 1).flatMap((line): InstalledModel[] => {
    const [name, id, size, ...rest] = line.trim().split(/\s{2,}/);
    const sizeBytes = size ? bytesOf(size) : undefined;
    if (!name || !id || sizeBytes === undefined) return [];
    return [{ name, id, sizeBytes, modified: rest.join(" ") }];
  });
}

/** The answer of GET /api/tags. */
export function parseTags(json: unknown): InstalledModel[] {
  const models = (json as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return [];
  return models.flatMap((entry: unknown): InstalledModel[] => {
    const m = (entry ?? {}) as Record<string, unknown>;
    if (typeof m.name !== "string" || typeof m.size !== "number") return [];
    const digest = typeof m.digest === "string" ? m.digest.slice(0, 12) : "";
    return [{ name: m.name, id: digest, sizeBytes: m.size, modified: typeof m.modified_at === "string" ? m.modified_at : "" }];
  });
}

const LAYER =
  /^pulling\s+\S+?\.*\s+(\d+)%\s*[▕|]?[^▏|]*[▏|]?\s*([\d.]+\s*[KMGT]?B)(?:\/([\d.]+\s*[KMGT]?B))?(?:\s+([\d.]+\s*[KMGT]?B)\/s)?(?:\s+((?:\d+h)?(?:\d+m)?(?:\d+s)?))?\s*$/i;

/** One cleaned line of `ollama pull` output. */
function parsePullLine(line: string): PullUpdate {
  const text = line.replace(SPINNER, "").trim();
  if (/^pulling manifest/i.test(text)) return { phase: "manifest", text };
  const layer = LAYER.exec(text);
  if (layer) {
    const completed = bytesOf(layer[2]!);
    const total = layer[3] ? bytesOf(layer[3]) : completed;
    const update: PullUpdate = { phase: "pulling", text, percent: Number(layer[1]), completedBytes: completed, totalBytes: total };
    if (layer[4]) update.speedBytesPerSec = bytesOf(layer[4]);
    if (layer[5]) update.etaSeconds = secondsOf(layer[5]);
    return update;
  }
  if (/^verifying/i.test(text)) return { phase: "verifying", text };
  if (/^writing manifest/i.test(text)) return { phase: "writing", text };
  if (/^success/i.test(text)) return { phase: "success", text };
  return { phase: "other", text };
}

/**
 * Feeds on raw output in any-size pieces and returns the lines that are complete. A progress bar is redrawn in place with
 * carriage returns, so both \r and \n end a line. Whatever has no ending yet waits for the next piece.
 */
export function createPullParser() {
  let pending = "";
  const lines = (parts: string[]): PullUpdate[] =>
    parts
      .map((part) => stripAnsi(part))
      .filter((part) => part.replace(SPINNER, "").trim() !== "")
      .map(parsePullLine);

  return {
    feed(chunk: string): PullUpdate[] {
      const parts = (pending + chunk).split(/[\r\n]/);
      pending = parts.pop() ?? "";
      return lines(parts);
    },
    flush(): PullUpdate[] {
      const rest = pending;
      pending = "";
      return lines([rest]);
    },
  };
}
