/**
 * The first time a folder is saved, its files only exist inside the container that is running now. This picks the saved
 * folders whose files should be copied over from that container, so the move to a saved folder does not lose them. Pure.
 */
export function volumesToAdopt(
  volumes: { name: string; path: string }[],
  existingVolumeNames: ReadonlySet<string>,
  previousContainer: string | null,
  isClean: boolean,
): { name: string; path: string }[] {
  if (isClean || !previousContainer) return [];
  return volumes.filter((volume) => !existingVolumeNames.has(volume.name));
}
