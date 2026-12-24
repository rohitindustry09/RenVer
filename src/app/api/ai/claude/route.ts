import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { aiGatewayState } from "@/lib/ai-gateway-server";
import { validateClaudeModel } from "@/lib/claude-cli";
import { claudeOverview, setClaudeModel, setFallbackModel } from "@/lib/claude-live";
import { validateModelName } from "@/lib/ollama-names";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Claude Code on this computer, the private AI address and what it has answered (counts only, never content). */
export async function GET() {
  try {
    return ok(await claudeOverview(aiGatewayState()));
  } catch (error) {
    return failFrom(error, 500);
  }
}

/** Body: `{ "model": "opus" | "sonnet" | "haiku" | null, "fallbackModel": "gemma3:1b" | null }`. */
async function handlePUT(request: Request) {
  try {
    const body = (await request.json()) as { model?: unknown; fallbackModel?: unknown };
    const model = validateClaudeModel(body.model);
    if (!model.ok) return fail(model.error, 400);
    let fallback: string | null = null;
    if (typeof body.fallbackModel === "string" && body.fallbackModel.trim()) {
      const checked = validateModelName(body.fallbackModel);
      if (!checked.ok) return fail(checked.error, 400);
      // Ollama's cloud models run on someone else's servers; the fallback must stay on this computer.
      if (/(^|[-:])cloud$/i.test(checked.value)) return fail("Choose a model that runs on this computer, not an Ollama cloud model.", 400);
      fallback = checked.value;
    }
    setClaudeModel(model.value);
    setFallbackModel(fallback);
    return ok({ model: model.value, fallbackModel: fallback });
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const PUT = audited("ai.claude", handlePUT, { detail: (b) => `model ${String(b.model ?? "default")}, fallback ${String(b.fallbackModel ?? "none")}` });
