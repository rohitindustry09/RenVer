import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeConfigDir, deleteSessionFiles } from "@/lib/claude-sessions";

const ID = "448b36f8-879c-4cbe-b10f-6c79a96ded6a";
const OTHER = "11111111-2222-4333-8444-555555555555";
const made: string[] = [];

function configDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "renver-claude-"));
  made.push(dir);
  for (const project of ["C--renver-data-claude-sandbox-p1", "C--somewhere-else"]) {
    fs.mkdirSync(path.join(dir, "projects", project), { recursive: true });
  }
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("deleteSessionFiles", () => {
  it("deletes the app's conversation wherever Claude Code saved it, and nothing else", () => {
    const dir = configDir();
    const a = path.join(dir, "projects", "C--renver-data-claude-sandbox-p1");
    const b = path.join(dir, "projects", "C--somewhere-else");
    fs.writeFileSync(path.join(a, `${ID}.jsonl`), "{}");
    fs.mkdirSync(path.join(a, ID));
    fs.writeFileSync(path.join(a, ID, "part.json"), "{}");
    fs.writeFileSync(path.join(b, `${ID}.jsonl`), "{}");
    fs.writeFileSync(path.join(a, `${OTHER}.jsonl`), "{}");

    expect(deleteSessionFiles(dir, ID)).toBe(3);
    expect(fs.existsSync(path.join(a, `${ID}.jsonl`))).toBe(false);
    expect(fs.existsSync(path.join(a, ID))).toBe(false);
    expect(fs.existsSync(path.join(b, `${ID}.jsonl`))).toBe(false);
    expect(fs.existsSync(path.join(a, `${OTHER}.jsonl`))).toBe(true);
  });

  it("does nothing for something that is not a session id, so no other path can be named", () => {
    const dir = configDir();
    fs.writeFileSync(path.join(dir, "projects", "keep.jsonl"), "{}");
    expect(deleteSessionFiles(dir, "../keep")).toBe(0);
    expect(deleteSessionFiles(dir, "*")).toBe(0);
    expect(fs.existsSync(path.join(dir, "projects", "keep.jsonl"))).toBe(true);
  });

  it("copes with no saved conversations at all", () => {
    expect(deleteSessionFiles(path.join(os.tmpdir(), "renver-no-such-dir-xyz"), ID)).toBe(0);
  });
});

describe("claudeConfigDir", () => {
  it("uses CLAUDE_CONFIG_DIR when set, otherwise .claude in the home folder", () => {
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "/srv/claude" }, "/home/r")).toBe("/srv/claude");
    expect(claudeConfigDir({}, "/home/r")).toBe(path.join("/home/r", ".claude"));
  });
});
