/** Rules for the model names RenVer passes to Ollama. Client-safe and pure. */

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_LENGTH = 128;
/** Letters, digits and . _ - / : only (library/llama3.2:1b, hf.co/user/repo:Q4_K_M). Nothing a shell could read as a command. */
const ALLOWED = /^[A-Za-z0-9._\-/:]+$/;

export function validateModelName(input: string): Checked<string> {
  const name = input.trim();
  if (name === "") return { ok: false, error: "Enter a model name, for example gemma3:1b." };
  if (name.length > MAX_LENGTH) return { ok: false, error: "That name is too long." };
  if (!ALLOWED.test(name)) return { ok: false, error: "A model name uses only letters, digits and . _ - / : (no spaces or other characters)." };
  if (name.includes("..")) return { ok: false, error: "A model name cannot contain .." };
  if (!/^[A-Za-z0-9]/.test(name)) return { ok: false, error: "A model name must start with a letter or a digit." };
  if (name.includes("//")) return { ok: false, error: "Use one slash (/) between the parts of a name." };
  if (/[:/]$/.test(name)) return { ok: false, error: "A model name cannot end with : or /." };
  return { ok: true, value: name };
}
