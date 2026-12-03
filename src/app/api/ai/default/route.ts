import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { ollamaClient, setDefaultModel } from "@/lib/ollama-live";
import { validateModelName } from "@/lib/ollama-names";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Body: `{ "model": "gemma3:1b" }`, or `{ "model": null }` to clear it. Only an installed model can be the default. */
async function handlePUT(request: Request) {
  try {
    const body = (await request.json()) as { model?: unknown };
    if (body.model === null) {
      setDefaultModel(null);
      return ok({ defaultModel: null });
    }
    const checked = validateModelName(typeof body.model === "string" ? body.model : "");
    if (!checked.ok) return fail(checked.error, 400);
    const installed = (await ollamaClient.models()).some((m) => m.name === checked.value);
    if (!installed) return fail(`${checked.value} is not installed. Download it first.`, 400);
    setDefaultModel(checked.value);
    void ollamaClient.warm(checked.value);
    return ok({ defaultModel: checked.value });
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const PUT = audited("ai.default", handlePUT, { detail: (b) => String(b.model ?? "none") });
