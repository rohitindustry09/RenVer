/** Finds the folders of a project that probably hold data its app writes, so they can be kept across deploys. Pure. */

export interface StorageSuggestion {
  /** The folder inside the container. */
  path: string;
  reason: string;
}

export interface StorageAdvice {
  suggestions: StorageSuggestion[];
  warnings: string[];
}

const DEFAULT_WORKDIR = "/app";
const SKIPPED_ROOTS = new Set(["node_modules", ".git", ".next", "dist", "build", "out", "coverage", ".cache"]);
/** Top-level folders whose name says "this is where data goes". */
const DATA_FOLDERS = ["uploads", "data", "storage", "media", "files", "db", "database", ".data"];
/** Folders inside public/ that hold uploads. */
const PUBLIC_DATA_FOLDERS = ["uploads", "files", "media"];
const DATABASE_FILE = /\.(sqlite3?|db)$/i;

/** The folder the app runs in: the last WORKDIR of its Dockerfile (relative ones join the previous), or /app. */
export function parseWorkdir(dockerfile: string | null): string {
  let current = DEFAULT_WORKDIR;
  let found = false;
  for (const line of (dockerfile ?? "").split(/\r?\n/)) {
    const match = /^\s*WORKDIR\s+(\S+)\s*$/i.exec(line);
    if (!match) continue;
    const value = match[1]!.replace(/\/+$/, "") || "/";
    current = value.startsWith("/") ? value : `${found ? current : DEFAULT_WORKDIR}/${value}`;
    found = true;
  }
  return current;
}

const join = (workdir: string, dir: string): string => `${workdir.replace(/\/+$/, "")}/${dir}`;

/** `files` are paths inside the project, with forward slashes. */
export function suggestStoragePaths(files: string[], workdir: string, already: string[]): StorageAdvice {
  const usable = files.filter((file) => !SKIPPED_ROOTS.has(file.split("/")[0] ?? ""));
  const seen = new Set<string>();
  const suggestions: StorageSuggestion[] = [];
  const add = (dir: string, reason: string) => {
    const path = join(workdir, dir);
    if (seen.has(path) || already.includes(path)) return;
    seen.add(path);
    suggestions.push({ path, reason });
  };

  // In the order the folders first appear in the project.
  for (const file of usable) {
    const parts = file.split("/");
    if (parts.length < 2) continue;
    const top = parts[0]!;
    if (DATA_FOLDERS.includes(top)) add(top, `Your project has a ${top} folder.`);
    const inPublic = parts[0] === "public" && parts.length > 2 ? parts[1]! : null;
    if (inPublic && PUBLIC_DATA_FOLDERS.includes(inPublic)) add(`public/${inPublic}`, `Your project has a public/${inPublic} folder.`);
  }

  const looseDatabases = usable.filter((f) => DATABASE_FILE.test(f) && !isInsideSuggested(f, seen, already, workdir));
  const warnings = looseDatabases.length
    ? [
        `${looseDatabases.join(", ")} ${looseDatabases.length === 1 ? "is a database file that sits" : "are database files that sit"} among your code. ` +
          "Its files are replaced by every deploy, so the data would be lost. Keep the database in its own folder (for example data/) and point the app at it.",
      ]
    : [];
  return { suggestions, warnings };
}

function isInsideSuggested(file: string, suggested: Set<string>, already: string[], workdir: string): boolean {
  const full = join(workdir, file);
  return [...suggested, ...already].some((folder) => full.startsWith(`${folder}/`));
}
