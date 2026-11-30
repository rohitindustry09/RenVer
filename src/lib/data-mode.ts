/** What a deploy does with a project's saved data. Pure. */

export interface DataModeConfig {
  /** Missing means true: data is kept. */
  keepData?: boolean;
  /** Which set of saved-folder volumes is current. Missing means 0, the original names. */
  dataGeneration?: number;
}

export interface DataModePlan {
  /** A clean deploy: the image is rebuilt without any cache and the saved folders start empty. */
  isClean: boolean;
  /** The volume generation this deploy's container uses. */
  generation: number;
  /** The generation to delete once this deploy is live, or null when nothing is replaced. */
  previousGeneration: number | null;
}

export function planDataMode(config: DataModeConfig): DataModePlan {
  const current = config.dataGeneration ?? 0;
  if (config.keepData === false) return { isClean: true, generation: current + 1, previousGeneration: current };
  return { isClean: false, generation: current, previousGeneration: null };
}
