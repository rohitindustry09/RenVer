import { createHash } from "node:crypto";

/**
 * The Docker volume that holds one folder of one project. Stable, so a redeploy finds its files again. Generation 0 is
 * the original name (so data saved before generations existed is still found); a later generation is a fresh, empty
 * volume, which is how a clean deploy starts with no saved data. Server only.
 */
export function volumeName(projectId: string, containerPath: string, generation = 0): string {
  const tag = createHash("sha256").update(containerPath).digest("hex").slice(0, 8);
  const base = `renver-vol-${projectId}-${tag}`;
  return generation > 0 ? `${base}-g${generation}` : base;
}

/** The volume a project's saved folder uses right now (its current generation). */
export function currentVolumeName(projectId: string, config: { dataGeneration?: number }, containerPath: string): string {
  return volumeName(projectId, containerPath, config.dataGeneration ?? 0);
}
