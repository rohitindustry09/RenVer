import { describe, expect, it } from "vitest";
import { validateModelName } from "@/lib/ollama-names";
import { createPullParser, parseOllamaList, parseTags, parseVersion, stripAnsi } from "@/lib/ollama-parse";

describe("validateModelName", () => {
  it.each(["gemma3:1b", "llama3.2:1b", "qwen2.5:0.5b", "library/llama3.2:1b", "hf.co/user/repo:Q4_K_M", "my_model-v2", "gemma3"])("accepts %s", (name) => {
    expect(validateModelName(name)).toEqual({ ok: true, value: name });
  });

  it("trims the text around a name", () => {
    expect(validateModelName("  gemma3:1b \n")).toEqual({ ok: true, value: "gemma3:1b" });
  });

  it.each([
    ["", /name/i],
    ["a b", /letters|spaces/i],
    ["gemma3:1b; rm -rf /", /letters/i],
    ["$(whoami)", /letters/i],
    ["`id`", /letters/i],
    ["a|b", /letters/i],
    ["-rf", /start/i],
    ["/etc/passwd", /start/i],
    ["../secret", /\.\./],
    ["a//b", /letters|slash/i],
    ["name:", /end/i],
    ["a".repeat(129), /long/i],
  ])("refuses %j", (name, why) => {
    const result = validateModelName(name);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(why);
  });
});

describe("parseVersion", () => {
  it("reads the version out of what ollama --version prints", () => {
    expect(parseVersion("ollama version is 0.40.19")).toBe("0.40.19");
    expect(parseVersion("ollama version is 0.5.1-rc2\n")).toBe("0.5.1-rc2");
  });
  it("reads the client version when the server is not running", () => {
    expect(parseVersion("Warning: could not connect to a running Ollama instance\nWarning: client version is 0.6.0")).toBe("0.6.0");
  });
  it("returns null when there is no version", () => {
    expect(parseVersion("command not found")).toBeNull();
  });
});

describe("parseOllamaList", () => {
  const real = "NAME         ID              SIZE      MODIFIED     \r\ngemma3:1b    97558784bdc9    806 MB    26 hours ago    \r\nllama3.2:1b  baf6a787fdff    1.3 GB    3 days ago\r\n";

  it("reads the table that ollama list prints (including Windows line endings)", () => {
    expect(parseOllamaList(real)).toEqual([
      { name: "gemma3:1b", id: "97558784bdc9", sizeBytes: 806_000_000, modified: "26 hours ago" },
      { name: "llama3.2:1b", id: "baf6a787fdff", sizeBytes: 1_300_000_000, modified: "3 days ago" },
    ]);
  });

  it("returns nothing for an empty list or for text that is not a table", () => {
    expect(parseOllamaList("NAME  ID  SIZE  MODIFIED\n")).toEqual([]);
    expect(parseOllamaList("")).toEqual([]);
    expect(parseOllamaList("Error: could not connect to ollama app, is it running?")).toEqual([]);
  });

  it("skips rows it cannot read", () => {
    expect(parseOllamaList("NAME  ID  SIZE  MODIFIED\nbroken row\nok:1b  abc123  1 GB  now")).toEqual([
      { name: "ok:1b", id: "abc123", sizeBytes: 1_000_000_000, modified: "now" },
    ]);
  });
});

describe("parseTags", () => {
  it("reads /api/tags", () => {
    const json = { models: [{ name: "gemma3:1b", size: 806067407, digest: "97558784bdc9175075a72655bf360b15da17df6b3b9e5182af9f8c0c8e58ba7c", modified_at: "2026-12-02T21:14:25+05:30" }] };
    expect(parseTags(json)).toEqual([{ name: "gemma3:1b", id: "97558784bdc9", sizeBytes: 806067407, modified: "2026-12-02T21:14:25+05:30" }]);
  });
  it("copes with garbage", () => {
    expect(parseTags(null)).toEqual([]);
    expect(parseTags({ models: "no" })).toEqual([]);
    expect(parseTags({ models: [{ nope: 1 }] })).toEqual([]);
  });
});

describe("stripAnsi", () => {
  it("removes colour, cursor and erase sequences", () => {
    expect(stripAnsi("\u001b[?25l\u001b[1Gpulling manifest \u001b[K\u001b[?25h")).toBe("pulling manifest ");
    expect(stripAnsi("\u001b[2K\u001b[1G\u001b[32mok\u001b[0m")).toBe("ok");
  });
});

describe("createPullParser", () => {
  it("reads a progress line with size, speed and time left", () => {
    const parser = createPullParser();
    const [update] = parser.feed("pulling dde5aa3fc5ff...  45% ▕███████       ▏ 1.2 GB/2.6 GB  5.3 MB/s   4m17s\n");
    expect(update).toMatchObject({ phase: "pulling", percent: 45, completedBytes: 1_200_000_000, totalBytes: 2_600_000_000, speedBytesPerSec: 5_300_000, etaSeconds: 257 });
  });

  it("handles lines redrawn with carriage returns, keeping only whole lines", () => {
    const parser = createPullParser();
    const a = parser.feed("pulling abc123...   3% ▕█ ▏ 30 MB/1.0 GB  5.0 MB/s  3m10s\r");
    const b = parser.feed("pulling abc123...   4% ▕█ ▏ 40 MB/1.0 GB  5.0 MB/s  3m8s\rpulling abc123...   5% ▕█ ▏ 50 MB/1.0 GB  5.1 MB/s  3m6s\r");
    expect(a).toHaveLength(1);
    expect(b.map((u) => u.percent)).toEqual([4, 5]);
  });

  it("waits for the rest of a line that arrives in pieces", () => {
    const parser = createPullParser();
    expect(parser.feed("pulling abc123...  1")).toEqual([]);
    const [update] = parser.feed("0% ▕█ ▏ 10 MB/100 MB  1.0 MB/s  1m30s\n");
    expect(update).toMatchObject({ percent: 10, completedBytes: 10_000_000, totalBytes: 100_000_000, etaSeconds: 90 });
  });

  it("understands the other phases", () => {
    const parser = createPullParser();
    const phases = parser.feed("pulling manifest\nverifying sha256 digest\nwriting manifest\nsuccess\n").map((u) => u.phase);
    expect(phases).toEqual(["manifest", "verifying", "writing", "success"]);
  });

  it("ignores spinner characters and ansi codes", () => {
    const parser = createPullParser();
    const [update] = parser.feed("\u001b[?25l\u001b[1G⠙ pulling manifest \u001b[K\n");
    expect(update).toMatchObject({ phase: "manifest" });
  });

  it("reads a finished layer that has no speed or time left", () => {
    const parser = createPullParser();
    const [update] = parser.feed("pulling 96c415656d37... 100% ▕████████████████▏ 4.7 GB\n");
    expect(update).toMatchObject({ phase: "pulling", percent: 100, completedBytes: 4_700_000_000, totalBytes: 4_700_000_000 });
  });

  it("passes unknown lines on as plain text and never throws", () => {
    const parser = createPullParser();
    const [update] = parser.feed("Error: pull model manifest: file does not exist\n");
    expect(update).toMatchObject({ phase: "other", text: "Error: pull model manifest: file does not exist" });
  });

  it("flush returns a last line that had no line break", () => {
    const parser = createPullParser();
    parser.feed("success");
    expect(parser.flush().map((u) => u.phase)).toEqual(["success"]);
  });
});
