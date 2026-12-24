import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { aiGatewayState } from "@/lib/ai-gateway-server";
import { claudeBinary, forgetTokenCache, getFallbackModel, newEncryptedAppToken } from "@/lib/claude-live";
import { getProject, updateProjectClaude } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Whether this app uses Claude, and whether the pieces it needs are there. The token itself is never sent. */
export async function GET(_request: Request, { params }: Params) {
  try {
    const project = getProject((await params).id);
    if (!project) return fail("Project not found.", 404);
    return ok({
      enabled: project.config.claude?.enabled ?? false,
      claudeInstalled: claudeBinary() !== null,
      fallbackModel: getFallbackModel(),
      gatewayListening: aiGatewayState().listening,
    });
  } catch (error) {
    return failFrom(error, 500);
  }
}

/**
 * Body: `{ "enabled": true }`. Switching on makes a new token for this app; switching off forgets it, so the old token
 * stops working at once. The variables reach the app on its next deploy.
 */
async function handlePUT(request: Request, { params }: Params) {
  try {
    const project = getProject((await params).id);
    if (!project) return fail("Project not found.", 404);
    const body = (await request.json()) as { enabled?: unknown };
    if (typeof body.enabled !== "boolean") return fail("Say whether Claude is on or off.", 400);
    if (body.enabled && project.config.claude?.enabled) return ok({ enabled: true, needsRedeploy: false });
    updateProjectClaude(project.id, body.enabled ? { enabled: true, tokenEncrypted: newEncryptedAppToken() } : null);
    forgetTokenCache();
    return ok({ enabled: body.enabled, needsRedeploy: true });
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const PUT = audited("project.claude", handlePUT, { detail: (b) => (b.enabled ? "on" : "off") });
