import fs from "node:fs";
import path from "node:path";
import { isSessionId } from "./claude-cli";

/** Where Claude Code keeps its login and its saved conversations. */
export function claudeConfigDir(env: Record<string, string | undefined>, homeDir: string): string {
  return env.CLAUDE_CONFIG_DIR || path.join(homeDir, ".claude");
}

/**
 * Deletes one saved conversation: Claude Code writes it as <id>.jsonl (and sometimes an <id> folder) under
 * projects/<folder it ran in>/. Only a real session id is accepted, so no other file can ever be named.
 * Returns how many entries were removed. Never throws.
 */
export function deleteSessionFiles(configDir: string, sessionId: string): number {
  if (!isSessionId(sessionId)) return 0;
  const projectsDir = path.join(configDir, "projects");
  let folders: fs.Dirent[];
  try {
    folders = fs.readdirSync(projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    return 0;
  }
  let removed = 0;
  for (const folder of folders) {
    for (const name of [`${sessionId}.jsonl`, sessionId]) {
      const target = path.join(projectsDir, folder.name, name);
      try {
        if (!fs.existsSync(target)) continue;
        fs.rmSync(target, { recursive: true, force: true });
        removed += 1;
      } catch {
        // Best effort: a file in use is left for the next reset.
      }
    }
  }
  return removed;
}
