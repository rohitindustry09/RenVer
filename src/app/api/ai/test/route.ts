import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { ollamaClient } from "@/lib/ollama-live";
import { validateModelName } from "@/lib/ollama-names";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TEST_PROMPT = "Reply with one short friendly sentence.";

/** Body: `{ "model": "gemma3:1b" }`. One tiny chat request; answers with the reply and how long it took. */
async function handlePOST(request: Request) {
  try {
    const body = (await request.json()) as { model?: unknown };
    const checked = validateModelName(typeof body.model === "string" ? body.model : "");
    if (!checked.ok) return fail(checked.error, 400);
    const result = await ollamaClient.chat(checked.value, TEST_PROMPT);
    return result.ok ? ok({ reply: result.reply, ms: result.ms }) : fail(result.error, 502);
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const POST = audited("ai.test", handlePOST, { detail: (b) => String(b.model ?? "") });
