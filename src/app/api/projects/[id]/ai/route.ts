import { audited } from "@/lib/audited";
import { fail, failFrom, ok } from "@/lib/api";
import { getProject, updateProjectOllama } from "@/lib/db";
import { getDefaultModel, ollamaClient, detectOllama } from "@/lib/ollama-live";
import { validateModelName } from "@/lib/ollama-names";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** This project's local AI settings, and whether Ollama is reachable right now (a live check). */
export async function GET(_request: Request, { params }: Params) {
  try {
    const project = getProject((await params).id);
    if (!project) return fail("Project not found.", 404);
    const [detected, server] = await Promise.all([detectOllama(), ollamaClient.version()]);
    const models = server.running ? (await ollamaClient.models()).map((m) => m.name) : [];
    return ok({
      enabled: project.config.ollama?.enabled ?? false,
      model: project.config.ollama?.model ?? null,
      defaultModel: getDefaultModel(),
      installed: detected.installed,
      running: server.running,
      models,
    });
  } catch (error) {
    return failFrom(error, 500);
  }
}

/**
 * Body: `{ "enabled": true, "model": "gemma3:1b" | null }`. It can only be switched on while Ollama is installed and
 * running. The variables reach the app on its next deploy.
 */
async function handlePUT(request: Request, { params }: Params) {
  try {
    const project = getProject((await params).id);
    if (!project) return fail("Project not found.", 404);
    const body = (await request.json()) as { enabled?: unknown; model?: unknown };
    if (typeof body.enabled !== "boolean") return fail("Say whether local AI is on or off.", 400);

    let model: string | null = null;
    if (typeof body.model === "string" && body.model.trim()) {
      const checked = validateModelName(body.model);
      if (!checked.ok) return fail(checked.error, 400);
      model = checked.value;
    }
    if (body.enabled) {
      const [detected, server] = await Promise.all([detectOllama(), ollamaClient.version()]);
      if (!detected.installed || !server.running) return fail("Local AI can only be switched on while Ollama is installed and running.", 409);
      if (model && !(await ollamaClient.models()).some((m) => m.name === model)) return fail(`${model} is not installed.`, 400);
    }
    updateProjectOllama(project.id, { enabled: body.enabled, model });
    return ok({ enabled: body.enabled, model, needsRedeploy: true });
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const PUT = audited("project.ai", handlePUT, { detail: (b) => `${b.enabled ? "on" : "off"}${typeof b.model === "string" && b.model ? ` (${b.model})` : ""}` });
