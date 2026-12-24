import { describe, expect, it } from "vitest";
import { providedVariables } from "@/lib/provided-env";

const names = (list: ReturnType<typeof providedVariables>) => list.map((v) => v.name);

describe("providedVariables", () => {
  it("lists nothing when no AI is switched on", () => {
    expect(providedVariables({}, [])).toEqual([]);
    expect(providedVariables({ claude: { enabled: false, tokenEncrypted: "x" }, ollama: { enabled: false } }, [])).toEqual([]);
  });

  it("lists the three Claude variables when Claude is on, by name only", () => {
    const list = providedVariables({ claude: { enabled: true, tokenEncrypted: "secret-blob" } }, []);
    expect(names(list)).toEqual(["RENVER_AI_AVAILABLE", "RENVER_AI_TOKEN", "RENVER_AI_URL"]);
    expect(list.every((v) => v.source === "Claude")).toBe(true);
    expect(JSON.stringify(list)).not.toContain("secret-blob");
  });

  it("lists the Ollama variables when local AI is on", () => {
    const list = providedVariables({ ollama: { enabled: true, model: "gemma3:1b" } }, []);
    expect(names(list)).toEqual(["OLLAMA_AVAILABLE", "OLLAMA_MODEL", "OLLAMA_URL"]);
    expect(list.every((v) => v.source === "Local AI (Ollama)")).toBe(true);
  });

  it("says when RenVer's value is used instead of one the person set themselves", () => {
    const list = providedVariables({ ollama: { enabled: true } }, ["OLLAMA_URL", "SHOPIFY_API_KEY"]);
    expect(list.find((v) => v.name === "OLLAMA_URL")?.replacesYours).toBe(true);
    expect(list.find((v) => v.name === "OLLAMA_MODEL")?.replacesYours).toBe(false);
  });
});
