import { formatBytes } from "./format";
import type { PullUpdate } from "./ollama-parse";

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;

/** 257 becomes "4 min 17 s". Empty when the time is unknown. */
export function formatEta(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < SECONDS_PER_MINUTE) return `${Math.round(seconds)} s`;
  if (seconds < SECONDS_PER_HOUR) return `${Math.floor(seconds / SECONDS_PER_MINUTE)} min ${Math.round(seconds % SECONDS_PER_MINUTE)} s`;
  return `${Math.floor(seconds / SECONDS_PER_HOUR)} h ${Math.floor((seconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE)} min`;
}

/** One line for a download: "45% · 1.1 GB of 2.4 GB · 5.1 MB/s · 4 min 17 s left". */
export function describeProgress(progress: PullUpdate | null): string {
  if (!progress) return "";
  if (progress.percent === undefined) return progress.text;
  const parts = [`${progress.percent}%`];
  if (progress.completedBytes !== undefined && progress.totalBytes !== undefined) parts.push(`${formatBytes(progress.completedBytes)} of ${formatBytes(progress.totalBytes)}`);
  if (progress.speedBytesPerSec !== undefined) parts.push(`${formatBytes(progress.speedBytesPerSec)}/s`);
  const eta = formatEta(progress.etaSeconds);
  if (eta) parts.push(`${eta} left`);
  return parts.join(" · ");
}
