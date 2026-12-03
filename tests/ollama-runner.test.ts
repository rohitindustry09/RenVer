import { describe, expect, it } from "vitest";
import { ollamaLibDir, runnerIsMissing } from "@/lib/ollama-runner";

describe("ollamaLibDir", () => {
  it("is the lib/ollama folder next to the program's bin folder", () => {
    expect(ollamaLibDir("/usr/bin/ollama")).toBe("/usr/lib/ollama");
    expect(ollamaLibDir("/usr/local/bin/ollama")).toBe("/usr/local/lib/ollama");
  });

  it("is unknown for a bare command name", () => {
    expect(ollamaLibDir("ollama")).toBeNull();
  });
});

describe("runnerIsMissing", () => {
  it("is true on Linux when the program exists but its lib/ollama folder does not", () => {
    expect(runnerIsMissing("linux", "/usr/bin/ollama", (p) => p === "/usr/bin/ollama")).toBe(true);
  });

  it("is false when the folder is there", () => {
    expect(runnerIsMissing("linux", "/usr/bin/ollama", () => true)).toBe(false);
  });

  it("is false on other systems and when the program itself is missing", () => {
    expect(runnerIsMissing("win32", "C:\ollama.exe", () => false)).toBe(false);
    expect(runnerIsMissing("darwin", "/opt/homebrew/bin/ollama", () => false)).toBe(false);
    expect(runnerIsMissing("linux", "/usr/bin/ollama", () => false)).toBe(false);
  });
});
