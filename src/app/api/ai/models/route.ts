import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { removeModel, startModelPull } from "@/lib/ollama-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const nameOf = (body: { name?: unknown }): string => (typeof body.name === "string" ? body.name : "");

/** Body: `{ "name": "gemma3:1b" }`. Starts the download with the real `ollama pull`; follow it on /api/ai/jobs. */
async function handlePOST(request: Request) {
  try {
    const result = await startModelPull(nameOf((await request.json()) as { name?: unknown }));
    return result.ok ? ok({ id: result.id }, 202) : fail(result.error, result.status);
  } catch (error) {
    return failFrom(error, 400);
  }
}

/** Body: `{ "name": "gemma3:1b" }`. Deletes the model from this computer. */
async function handleDELETE(request: Request) {
  try {
    const result = await removeModel(nameOf((await request.json()) as { name?: unknown }));
    return result.ok ? ok({ removed: true }) : fail(result.error, 400);
  } catch (error) {
    return failFrom(error, 400);
  }
}

export const POST = audited("ai.model.pull", handlePOST, { detail: (b) => String(b.name ?? "") });
export const DELETE = audited("ai.model.remove", handleDELETE, { detail: (b) => String(b.name ?? "") });
