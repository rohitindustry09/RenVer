import { describe, expect, it } from "vitest";
import { planDataMode } from "@/lib/data-mode";
import { parseWorkdir, suggestStoragePaths } from "@/lib/storage-suggest";
import { volumeName } from "@/lib/volume-name";

describe("volumeName", () => {
  it("keeps the same name for the first generation, so existing saved data is found again", () => {
    expect(volumeName("p1", "/data")).toBe(volumeName("p1", "/data", 0));
    expect(volumeName("p1", "/data")).toMatch(/^renver-vol-p1-[0-9a-f]{8}$/);
  });

  it("gives a later generation its own volume", () => {
    const first = volumeName("p1", "/data", 0);
    const second = volumeName("p1", "/data", 2);
    expect(second).toBe(`${first}-g2`);
    expect(second).not.toBe(first);
  });

  it("separates folders and projects", () => {
    expect(volumeName("p1", "/data")).not.toBe(volumeName("p1", "/uploads"));
    expect(volumeName("p1", "/data")).not.toBe(volumeName("p2", "/data"));
  });
});

describe("planDataMode", () => {
  it("keeps data by default: no clean build, same volumes", () => {
    expect(planDataMode({})).toEqual({ isClean: false, generation: 0, previousGeneration: null });
  });

  it("keeps the current generation when keeping data", () => {
    expect(planDataMode({ keepData: true, dataGeneration: 3 })).toEqual({ isClean: false, generation: 3, previousGeneration: null });
  });

  it("starts a fresh generation, and remembers the old one to remove, for a clean deploy", () => {
    expect(planDataMode({ keepData: false })).toEqual({ isClean: true, generation: 1, previousGeneration: 0 });
    expect(planDataMode({ keepData: false, dataGeneration: 2 })).toEqual({ isClean: true, generation: 3, previousGeneration: 2 });
  });
});

describe("parseWorkdir", () => {
  it("reads the last absolute WORKDIR of a Dockerfile", () => {
    expect(parseWorkdir("FROM node\nWORKDIR /srv/app\nRUN npm ci\nWORKDIR /srv/site\n")).toBe("/srv/site");
  });
  it("joins a relative WORKDIR onto the previous one", () => {
    expect(parseWorkdir("FROM node\nWORKDIR /app\nWORKDIR web\n")).toBe("/app/web");
  });
  it("defaults to /app, and ignores comments and other words that contain workdir", () => {
    expect(parseWorkdir("FROM node\n# WORKDIR /nope\nRUN echo WORKDIR /nope\n")).toBe("/app");
    expect(parseWorkdir(null)).toBe("/app");
  });
});

describe("suggestStoragePaths", () => {
  const suggest = (files: string[], already: string[] = [], workdir = "/app") => suggestStoragePaths(files, workdir, already);

  it("suggests a data, uploads or storage folder with the path inside the container", () => {
    const { suggestions } = suggest(["package.json", "src/index.js", "uploads/a.png", "data/store.json", "storage/x.txt"]);
    expect(suggestions.map((s) => s.path)).toEqual(["/app/uploads", "/app/data", "/app/storage"]);
    expect(suggestions[0]!.reason).toMatch(/uploads/i);
  });

  it("finds public/uploads and dot folders too", () => {
    const { suggestions } = suggest(["public/uploads/a.png", ".data/db.json"]);
    expect(suggestions.map((s) => s.path)).toEqual(["/app/public/uploads", "/app/.data"]);
  });

  it("works with another WORKDIR", () => {
    expect(suggest(["data/a.json"], [], "/srv/site").suggestions.map((s) => s.path)).toEqual(["/srv/site/data"]);
  });

  it("does not look inside dependencies or build output", () => {
    const { suggestions } = suggest(["node_modules/pkg/data/x.js", ".git/data/y", ".next/storage/z", "dist/uploads/w"]);
    expect(suggestions).toEqual([]);
  });

  it("skips folders that are already saved", () => {
    expect(suggest(["data/a.json", "uploads/b.png"], ["/app/data"]).suggestions.map((s) => s.path)).toEqual(["/app/uploads"]);
  });

  it("warns about a database file that sits among the code, because its folder cannot be saved safely", () => {
    const { suggestions, warnings } = suggest(["package.json", "app.sqlite", "prisma/schema.prisma", "prisma/dev.db"]);
    expect(suggestions).toEqual([]);
    expect(warnings.join(" ")).toContain("app.sqlite");
    expect(warnings.join(" ")).toContain("prisma/dev.db");
    expect(warnings.join(" ")).toMatch(/own folder/i);
  });

  it("does not warn about a database file that already lives in a data folder", () => {
    const { suggestions, warnings } = suggest(["data/app.db"]);
    expect(suggestions.map((s) => s.path)).toEqual(["/app/data"]);
    expect(warnings).toEqual([]);
  });

  it("has nothing to say about an ordinary project", () => {
    expect(suggest(["package.json", "src/a.ts", "README.md"])).toEqual({ suggestions: [], warnings: [] });
  });
});
