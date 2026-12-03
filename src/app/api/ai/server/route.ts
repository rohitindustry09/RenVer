import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { ollamaServer, startOllamaServer } from "@/lib/ollama-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Body: `{ "action": "start" | "stop" }`. */
async function handlePOST(request: Request) {
  try {
    const body = (await request.json()) as { action?: unknown };
    if (body.action !== "start" && body.action !== "stop") return fail('Action must be "start" or "stop".', 400);
    const result = body.action === "start" ? await startOllamaServer() : await ollamaServer().stop();
    return result.ok ? ok(result) : fail(result.error, 502);
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const POST = audited("ai.server", handlePOST, { detail: (b) => String(b.action ?? "") });
