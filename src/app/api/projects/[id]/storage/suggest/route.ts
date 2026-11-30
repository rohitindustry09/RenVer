import fs from "node:fs";
import path from "node:path";
import { fail, ok } from "@/lib/api";
import { suggestFromChanges } from "@/lib/container-changes";
import { dockerDiff } from "@/lib/docker";
import { getProject, latestUploadId } from "@/lib/db";
import { parseWorkdir, suggestStoragePaths } from "@/lib/storage-suggest";
import { sourceDirFor } from "@/lib/uploads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_DEPTH = 3;
const MAX_FILES = 4000;
const SKIPPED = new Set(["node_modules", ".git", ".next", "dist", "build", "out", "coverage", ".cache"]);

/** The project's files (paths with forward slashes), a few levels deep, without dependencies and build output. */
function listFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, prefix: string, depth: number) => {
    if (depth > MAX_DEPTH || found.length >= MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIPPED.has(entry.name) && depth === 0) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), relative, depth + 1);
      else found.push(relative);
    }
  };
  walk(root, "", 0);
  return found;
}

/** Folders of this project's code that probably hold data its app writes, so they can be kept across deploys. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const project = getProject((await params).id);
  if (!project) return fail("Project not found.", 404);
  const uploadId = latestUploadId(project.id);
  if (!uploadId) return ok({ workdir: null, suggestions: [], warnings: [] });
  try {
    const already = project.config.storage ?? [];
    const root = sourceDirFor(uploadId);
    const dockerfile = (() => {
      try {
        return fs.readFileSync(path.join(root, "Dockerfile"), "utf8");
      } catch {
        return null;
      }
    })();
    const workdir = parseWorkdir(dockerfile);
    const fromCode = suggestStoragePaths(listFiles(root), workdir, already);
    // What the running app has really written is the best evidence, so it comes first.
    const fromApp = project.container && project.status === "running"
      ? suggestFromChanges(await dockerDiff(project.container).catch(() => []), workdir, already)
      : { suggestions: [], warnings: [] };
    const known = new Set(fromApp.suggestions.map((s) => s.path));
    return ok({
      workdir,
      isRunning: Boolean(project.container) && project.status === "running",
      suggestions: [...fromApp.suggestions, ...fromCode.suggestions.filter((s) => !known.has(s.path))],
      warnings: [...new Set([...fromApp.warnings, ...fromCode.warnings])],
    });
  } catch {
    return ok({ workdir: null, suggestions: [], warnings: [] });
  }
}
