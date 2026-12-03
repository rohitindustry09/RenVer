import path from "node:path";

/** Where Linux keeps Ollama's runner libraries: `lib/ollama` beside the `bin` folder the program is in. Null for a bare command name. */
export function ollamaLibDir(binary: string): string | null {
  if (!path.posix.isAbsolute(binary)) return null;
  return path.posix.join(path.posix.dirname(path.posix.dirname(binary)), "lib", "ollama");
}

/**
 * Whether an install is broken: on Linux the program is there but its runner folder is not (an interrupted or partial
 * unpack). Ollama then starts but cannot run any model. Other systems bundle the runner with the program.
 */
export function runnerIsMissing(platform: string, binary: string, exists: (path: string) => boolean): boolean {
  if (platform !== "linux" || !exists(binary)) return false;
  const lib = ollamaLibDir(binary);
  return lib !== null && !exists(lib);
}
