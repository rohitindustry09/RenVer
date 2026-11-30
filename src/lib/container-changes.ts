import type { StorageAdvice, StorageSuggestion } from "./storage-suggest";

/** Parts of a container that are scratch space, not data: caches, logs, temporary files, dependencies, build output. */
const NOISE_PREFIXES = ["/tmp", "/proc", "/sys", "/dev", "/run", "/var/cache", "/var/log", "/var/tmp", "/var/lib/apt", "/var/lib/dpkg", "/root", "/etc"];
const NOISE_SEGMENTS = new Set(["node_modules", ".next", ".cache", ".npm", ".git", "__pycache__"]);

const isNoise = (path: string): boolean => NOISE_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`)) || path.split("/").some((part) => NOISE_SEGMENTS.has(part));
const parentOf = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";
const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/**
 * What `docker diff` says an app changed in its container, turned into the folders worth keeping. Every added file
 * points at the top folder the app created for it (or the existing folder it wrote into). A file written right next to the
 * code gets a warning instead: that folder is replaced by every deploy, so it cannot be saved.
 */
export function suggestFromChanges(lines: string[], workdir: string, already: string[]): StorageAdvice {
  const kinds = new Map<string, string>();
  for (const line of lines) {
    const match = /^([ACD])\s+(\/.+)$/.exec(line.trim());
    if (match && !isNoise(match[2]!)) kinds.set(match[2]!, match[1]!);
  }

  const paths = [...kinds.keys()];
  // An added entry is a file when no other entry lives inside it.
  const addedFiles = paths.filter((p) => kinds.get(p) === "A" && !paths.some((other) => other.startsWith(`${p}/`)));

  const suggestions: StorageSuggestion[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const root = workdir.replace(/\/+$/, "") || "/";

  for (const file of addedFiles) {
    let folder = parentOf(file);
    if (folder === root || folder === "/") {
      warnings.push(`${file} was written next to your code. That folder is replaced by every deploy, so the file would be lost. Keep it in its own folder (for example data/) and point the app at it.`);
      continue;
    }
    // Go up while the app itself created the parent: the top folder it made is the one that holds all of this.
    while (kinds.get(parentOf(folder)) === "A" && parentOf(folder) !== root && parentOf(folder) !== "/") folder = parentOf(folder);
    if (seen.has(folder) || already.some((saved) => folder === saved || folder.startsWith(`${saved}/`))) continue;
    seen.add(folder);
    suggestions.push({ path: folder, reason: `Your app wrote files here (for example ${baseName(file)}).` });
  }
  return { suggestions, warnings: [...new Set(warnings)] };
}
