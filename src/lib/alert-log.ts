import type { Alert } from "./alerts";

const PRINTED_SEVERITIES: readonly Alert["severity"][] = ["error", "warning"];

/**
 * The console lines for what changed since the last check: each new problem once, and a note when one goes away.
 * `activeIds` is what to remember for the next check. Pure, so it is easy to test.
 */
export function describeAlertChanges(previousIds: readonly string[], current: readonly Alert[]): { lines: string[]; activeIds: string[] } {
  const relevant = current.filter((a) => PRINTED_SEVERITIES.includes(a.severity));
  const before = new Set(previousIds);
  const now = new Set(relevant.map((a) => a.id));
  const appeared = relevant.filter((a) => !before.has(a.id)).map((a) => `[renver] ALERT (${a.severity}): ${a.title} - ${a.detail}`);
  const gone = previousIds.filter((id) => !now.has(id)).map((id) => `[renver] resolved: ${id}`);
  return { lines: [...appeared, ...gone], activeIds: relevant.map((a) => a.id) };
}
