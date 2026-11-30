import { describe, expect, it } from "vitest";
import { suggestFromChanges } from "@/lib/container-changes";

const run = (lines: string[], already: string[] = [], workdir = "/app") => suggestFromChanges(lines, workdir, already);

describe("suggestFromChanges", () => {
  it("suggests the folder the app created, with its path inside the container", () => {
    const { suggestions } = run(["C /app", "A /app/uploads", "A /app/uploads/photo.png", "A /app/uploads/doc.pdf"]);
    expect(suggestions.map((s) => s.path)).toEqual(["/app/uploads"]);
    expect(suggestions[0]!.reason).toMatch(/wrote|created|files/i);
  });

  it("suggests an existing folder the app added files to", () => {
    const { suggestions } = run(["C /app", "C /app/data", "A /app/data/store.json"]);
    expect(suggestions.map((s) => s.path)).toEqual(["/app/data"]);
  });

  it("goes up to the top folder the app created, not the deepest one", () => {
    const { suggestions } = run(["A /app/media", "A /app/media/2026", "A /app/media/2026/11", "A /app/media/2026/11/a.jpg"]);
    expect(suggestions.map((s) => s.path)).toEqual(["/app/media"]);
  });

  it("suggests one folder for many files, and several folders when there are several", () => {
    const { suggestions } = run(["A /app/uploads", "A /app/uploads/1.png", "A /app/uploads/2.png", "A /app/data", "A /app/data/x.db"]);
    expect(suggestions.map((s) => s.path)).toEqual(["/app/uploads", "/app/data"]);
  });

  it("warns about a file written next to the code, because that folder cannot be saved safely", () => {
    const { suggestions, warnings } = run(["C /app", "A /app/app.sqlite"]);
    expect(suggestions).toEqual([]);
    expect(warnings.join(" ")).toContain("app.sqlite");
    expect(warnings.join(" ")).toMatch(/own folder/i);
  });

  it("ignores caches, logs, temporary files and dependencies", () => {
    const { suggestions, warnings } = run([
      "A /tmp/x",
      "A /var/cache/y",
      "A /var/log/z.log",
      "A /root/.npm/_logs/a.log",
      "A /app/node_modules/pkg/index.js",
      "A /app/.next/cache/webpack/a.pack",
      "A /app/.cache/b",
      "A /proc/1/x",
    ]);
    expect(suggestions).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("ignores deleted and changed entries on their own", () => {
    expect(run(["D /app/old.txt", "C /app/data"])).toEqual({ suggestions: [], warnings: [] });
  });

  it("skips folders that are already saved, and anything inside them", () => {
    const { suggestions } = run(["A /app/uploads", "A /app/uploads/1.png", "A /app/data/a.json"], ["/app/uploads"]);
    expect(suggestions.map((s) => s.path)).toEqual(["/app/data"]);
  });

  it("copes with empty output", () => {
    expect(run([])).toEqual({ suggestions: [], warnings: [] });
  });
});
