import { describe, expect, it } from "vitest";
import { REQUIRED_FLAGS, claudeChildEnv, claudeInput, isSessionId, sessionProblem, stdinFor, findClaude, lockedClaudeArgs, missingRequiredFlags, parseClaudeFlags, parseClaudeOutput, parseClaudeVersion, validateClaudeModel } from "@/lib/claude-cli";

const existsIn = (files: string[]) => (file: string) => files.includes(file);

describe("findClaude", () => {
  it("prefers CLAUDE_PATH when it points at the program", () => {
    const env = { CLAUDE_PATH: "D:\\tools\\claude.exe", PATH: "" };
    expect(findClaude("win32", env, existsIn(["D:\\tools\\claude.exe"]))).toBe("D:\\tools\\claude.exe");
  });

  it("prefers the copy on PATH (the one a terminal runs) over the native installer's folder", () => {
    const env = { USERPROFILE: "C:\\Users\\shiv", PATH: "C:\\tools" };
    const files = ["C:\\tools\\claude.exe", "C:\\Users\\shiv\\.local\\bin\\claude.exe"];
    expect(findClaude("win32", env, existsIn(files))).toBe("C:\\tools\\claude.exe");
  });

  it("finds the native installer's copy in the user's .local\\bin on Windows", () => {
    const env = { USERPROFILE: "C:\\Users\\shiv", PATH: "C:\\Windows" };
    expect(findClaude("win32", env, existsIn(["C:\\Users\\shiv\\.local\\bin\\claude.exe"]))).toBe("C:\\Users\\shiv\\.local\\bin\\claude.exe");
  });

  it("follows an npm claude.cmd to the real claude.exe, so no shell is ever needed", () => {
    const env = { USERPROFILE: "C:\\Users\\shiv", PATH: "C:\\nvm4w\\nodejs" };
    const exe = "C:\\nvm4w\\nodejs\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";
    expect(findClaude("win32", env, existsIn(["C:\\nvm4w\\nodejs\\claude.cmd", exe]))).toBe(exe);
  });

  it("never returns a .cmd or .ps1 script on Windows", () => {
    const env = { USERPROFILE: "C:\\Users\\shiv", PATH: "C:\\nvm4w\\nodejs" };
    expect(findClaude("win32", env, existsIn(["C:\\nvm4w\\nodejs\\claude.cmd", "C:\\nvm4w\\nodejs\\claude.ps1"]))).toBeNull();
  });

  it("finds claude on PATH or in ~/.local/bin on Linux and macOS", () => {
    expect(findClaude("linux", { HOME: "/home/a", PATH: "/usr/bin" }, existsIn(["/usr/bin/claude"]))).toBe("/usr/bin/claude");
    expect(findClaude("darwin", { HOME: "/Users/a", PATH: "/usr/bin" }, existsIn(["/Users/a/.local/bin/claude"]))).toBe("/Users/a/.local/bin/claude");
  });

  it("returns null when Claude Code is not installed", () => {
    expect(findClaude("linux", { HOME: "/home/a", PATH: "/usr/bin" }, existsIn([]))).toBeNull();
  });
});

const NEW_FLAGS = new Set([...REQUIRED_FLAGS, "--settings"]);

describe("lockedClaudeArgs", () => {
  const args = lockedClaudeArgs({ model: null, flags: NEW_FLAGS });

  it("runs one answer in print mode, reading and printing JSON lines, and saves nothing", () => {
    expect(args[0]).toBe("-p");
    expect(args[args.indexOf("--input-format") + 1]).toBe("stream-json");
    expect(args[args.indexOf("--output-format") + 1]).toBe("stream-json");
    expect(args).toContain("--verbose");
    expect(args).toContain("--no-session-persistence");
  });

  it("removes every tool, every MCP server and every customisation", () => {
    const at = (flag: string) => args[args.indexOf(flag) + 1];
    expect(at("--tools")).toBe("");
    expect(at("--disallowedTools")).toBe("mcp__*");
    expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--restricted", "--safe-mode"]));
    expect(at("--permission-mode")).toBe("dontAsk");
  });

  it("replaces the whole system prompt with RenVer's own fixed text", () => {
    expect(args[args.indexOf("--system-prompt") + 1]).toMatch(/no tools/i);
  });

  it("turns off skills, slash commands, settings files, plugins and hooks", () => {
    expect(args).toEqual(expect.arrayContaining(["--disable-slash-commands", "--safe-mode", "--restricted"]));
    expect(JSON.parse(args[args.indexOf("--settings") + 1]!)).toEqual({ disableAllHooks: true });
  });

  it("puts only fixed text and the model alias on the command line", () => {
    const fixed = new Set(lockedClaudeArgs({ model: null, flags: NEW_FLAGS }));
    const withModel = lockedClaudeArgs({ model: "haiku", flags: NEW_FLAGS });
    expect(withModel.filter((a) => !fixed.has(a))).toEqual(["--model", "haiku"]);
  });

  it("adds the model only when one is chosen", () => {
    expect(args).not.toContain("--model");
    const withModel = lockedClaudeArgs({ model: "sonnet", flags: NEW_FLAGS });
    expect(withModel[withModel.indexOf("--model") + 1]).toBe("sonnet");
  });

  it("treats the full lockdown as required, so an older Claude Code is refused rather than run with less", () => {
    expect(REQUIRED_FLAGS).toEqual(expect.arrayContaining(["--safe-mode", "--restricted", "--disable-slash-commands"]));
  });

  it("never lets the prompt itself become an argument", () => {
    expect(args.some((a) => a.includes("hello there"))).toBe(false);
  });
});

describe("validateClaudeModel", () => {
  it("accepts the three aliases and null", () => {
    expect(validateClaudeModel("opus")).toEqual({ ok: true, value: "opus" });
    expect(validateClaudeModel(null)).toEqual({ ok: true, value: null });
  });

  it("refuses anything else, so nothing odd reaches the command line", () => {
    expect(validateClaudeModel("--dangerously-skip-permissions").ok).toBe(false);
    expect(validateClaudeModel("gpt").ok).toBe(false);
  });
});

describe("claudeChildEnv", () => {
  const base = {
    PATH: "C:\\bin",
    USERPROFILE: "C:\\Users\\shiv",
    APPDATA: "C:\\Users\\shiv\\AppData\\Roaming",
    RENVER_SECRET: "nope",
    CLOUDFLARE_TOKEN: "nope",
    DATABASE_URL: "nope",
    ANTHROPIC_API_KEY: "sk-test",
  };
  const env = claudeChildEnv(base);

  it("keeps only what Claude Code needs to find its login and run", () => {
    expect(env).toMatchObject({ PATH: "C:\\bin", USERPROFILE: "C:\\Users\\shiv", APPDATA: "C:\\Users\\shiv\\AppData\\Roaming", ANTHROPIC_API_KEY: "sk-test" });
  });

  it("never passes RenVer's own secrets to it", () => {
    expect(env).not.toHaveProperty("RENVER_SECRET");
    expect(env).not.toHaveProperty("CLOUDFLARE_TOKEN");
    expect(env).not.toHaveProperty("DATABASE_URL");
  });

  it("stops @file references from reading files", () => {
    expect(env.CLAUDE_CODE_DISABLE_ATTACHMENTS).toBe("1");
  });

  it("turns off telemetry, error reports and auto-updates", () => {
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe("1");
    expect(env.DISABLE_AUTOUPDATER).toBe("1");
  });
});

describe("parseClaudeOutput", () => {
  it("reads the answer from the result object", () => {
    const out = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Hello!" });
    expect(parseClaudeOutput(out)).toEqual({ ok: true, text: "Hello!" });
  });

  it("reads the result from an array of messages", () => {
    const out = JSON.stringify([{ type: "system" }, { type: "result", is_error: false, result: "Hi" }]);
    expect(parseClaudeOutput(out)).toEqual({ ok: true, text: "Hi" });
  });

  it("reports Claude Code's own error, shortened", () => {
    const out = JSON.stringify({ type: "result", is_error: true, result: "Not logged in · Please run /login" });
    expect(parseClaudeOutput(out)).toEqual({ ok: false, error: "Not logged in · Please run /login" });
  });

  it("reads the result line from Claude Code's JSON-lines output", () => {
    const out = [JSON.stringify({ type: "system", subtype: "init" }), JSON.stringify({ type: "assistant" }), JSON.stringify({ type: "result", is_error: false, result: "Red" }), ""].join("\n");
    expect(parseClaudeOutput(out)).toEqual({ ok: true, text: "Red" });
  });

  it("says so when the output is not what Claude Code prints", () => {
    expect(parseClaudeOutput("oops").ok).toBe(false);
    expect(parseClaudeOutput("").ok).toBe(false);
  });
});

describe("parseClaudeVersion", () => {
  it("reads the version number", () => {
    expect(parseClaudeVersion("2.1.358 (Claude Code)\n")).toBe("2.1.358");
    expect(parseClaudeVersion("nothing")).toBeNull();
  });
});

describe("parseClaudeFlags", () => {
  const help = [
    "Usage: claude [options] [command] [prompt]",
    "Options:",
    "  -p, --print                           Print response and exit",
    "  --tools <tools...>                    Built-in tools to make available",
    "  --disallowedTools, --disallowed-tools <tools...>",
    "                                        and --settings still apply; add",
  ].join("\n");

  it("reads the flags at the start of each option line, not ones mentioned in descriptions", () => {
    const flags = parseClaudeFlags(help);
    expect([...flags].sort()).toEqual(["--disallowedTools", "--print", "--tools"]);
  });

  it("lists the required flags a version lacks", () => {
    expect(missingRequiredFlags(new Set(REQUIRED_FLAGS))).toEqual([]);
    expect(missingRequiredFlags(new Set(["--tools"]))).toContain("--strict-mcp-config");
  });
});

describe("stdinFor", () => {
  it("sends the request alone when there are no app instructions", () => {
    expect(stdinFor(null, "hello")).toBe("hello");
  });

  it("puts the app's instructions first, then the request", () => {
    const text = stdinFor("Be brief.", "hello");
    expect(text.indexOf("Be brief.")).toBeLessThan(text.indexOf("hello"));
  });
});

describe("app sessions", () => {
  const ID = "448b36f8-879c-4cbe-b10f-6c79a96ded6a";
  const FLAGS = new Set(REQUIRED_FLAGS);

  it("starts an app's conversation under its own session id, and saves it", () => {
    const args = lockedClaudeArgs({ model: null, flags: FLAGS, session: { id: ID, resume: false } });
    expect(args[args.indexOf("--session-id") + 1]).toBe(ID);
    expect(args).not.toContain("--no-session-persistence");
    expect(args).not.toContain("--resume");
  });

  it("continues an app's conversation with --resume", () => {
    const args = lockedClaudeArgs({ model: null, flags: FLAGS, session: { id: ID, resume: true } });
    expect(args[args.indexOf("--resume") + 1]).toBe(ID);
    expect(args).not.toContain("--session-id");
    expect(args).not.toContain("--no-session-persistence");
  });

  it("keeps the full lockdown in a session", () => {
    const args = lockedClaudeArgs({ model: null, flags: FLAGS, session: { id: ID, resume: true } });
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toEqual(expect.arrayContaining(["--safe-mode", "--restricted", "--disable-slash-commands", "--strict-mcp-config"]));
  });

  it("refuses a session id that is not a UUID, so nothing odd reaches the command line", () => {
    expect(isSessionId(ID)).toBe(true);
    expect(isSessionId("../../x")).toBe(false);
    expect(isSessionId(`${ID} --tools Bash`)).toBe(false);
    expect(() => lockedClaudeArgs({ model: null, flags: FLAGS, session: { id: "--tools", resume: true } })).toThrow();
  });

  it("needs a Claude Code that can start and resume sessions", () => {
    expect(REQUIRED_FLAGS).toEqual(expect.arrayContaining(["--session-id", "--resume"]));
  });

  it("recognises Claude Code saying the session does not exist yet", () => {
    expect(sessionProblem(`No conversation found with session ID: ${ID}`)).toBe("missing");
    expect(sessionProblem("Not logged in")).toBeNull();
  });
});

describe("claudeInput", () => {
  const PNG = "iVBORw0KGgo=";
  const parse = (line: string) => JSON.parse(line) as { type: string; message: { role: string; content: { type: string; text?: string; source?: { type: string; media_type: string; data: string } }[] } };

  it("is one JSON line holding the app's message", () => {
    const line = claudeInput(null, "hello", []);
    expect(line.endsWith("\n")).toBe(true);
    expect(line.trim().includes("\n")).toBe(false);
    const message = parse(line);
    expect(message.type).toBe("user");
    expect(message.message.content).toEqual([{ type: "text", text: "hello" }]);
  });

  it("puts pictures and PDFs before the text, as images and documents", () => {
    const message = parse(claudeInput("Be brief.", "What is this?", [{ type: "image/png", data: PNG }, { type: "application/pdf", data: "JVBERi0=" }]));
    const [image, pdf, text] = message.message.content;
    expect(image).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } });
    expect(pdf).toEqual({ type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" } });
    expect(text!.text).toContain("Be brief.");
    expect(text!.text).toContain("What is this?");
  });

  it("needs a Claude Code that reads and prints JSON lines", () => {
    expect(REQUIRED_FLAGS).toEqual(expect.arrayContaining(["--input-format", "--output-format", "--verbose"]));
  });
});

