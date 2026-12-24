import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { aiGatewayState } from "@/lib/ai-gateway-server";
import { claudeBinary, forgetAppClaude, forgetTokenCache, getFallbackModel, newEncryptedAppToken, newSessionId, resetConversation } from "@/lib/claude-live";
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
      allowFiles: project.config.claude?.allowFiles === true,
      claudeInstalled: claudeBinary() !== null,
      fallbackModel: getFallbackModel(),
      gatewayListening: aiGatewayState().listening,
    });
  } catch (error) {
    return failFrom(error, 500);
  }
}

/**
 * Body: `{ "enabled": true }`, `{ "allowFiles": true }` or `{ "reset": true }`. allowFiles lets this app send pictures
 * and PDFs (off by default, for every app). Switching on makes a new token and a new conversation for this app;
 * switching off forgets the token (so it stops working at once) and deletes the app's conversation. Reset starts a new
 * conversation and deletes the old one. The variables reach the app on its next deploy.
 */
async function handlePUT(request: Request, { params }: Params) {
  try {
    const project = getProject((await params).id);
    if (!project) return fail("Project not found.", 404);
    const body = (await request.json()) as { enabled?: unknown; reset?: unknown; allowFiles?: unknown };
    if (typeof body.allowFiles === "boolean") {
      const claude = project.config.claude;
      if (!claude?.enabled) return fail("Switch Claude on for this app first.", 409);
      updateProjectClaude(project.id, { ...claude, allowFiles: body.allowFiles });
      return ok({ enabled: true, allowFiles: body.allowFiles, needsRedeploy: false });
    }
    if (body.reset === true) {
      if (!project.config.claude?.enabled) return fail("Claude is off for this app.", 409);
      resetConversation(project.id);
      return ok({ enabled: true, needsRedeploy: false, reset: true });
    }
    if (typeof body.enabled !== "boolean") return fail("Say whether Claude is on or off.", 400);
    if (body.enabled && project.config.claude?.enabled) return ok({ enabled: true, needsRedeploy: false });
    updateProjectClaude(project.id, body.enabled ? { enabled: true, tokenEncrypted: newEncryptedAppToken(), sessionId: newSessionId() } : null);
    if (!body.enabled) forgetAppClaude(project);
    forgetTokenCache();
    return ok({ enabled: body.enabled, needsRedeploy: true });
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const PUT = audited("project.claude", handlePUT, { detail: (b) => (typeof b.allowFiles === "boolean" ? `pictures and PDFs ${b.allowFiles ? "on" : "off"}` : b.reset === true ? "new conversation" : b.enabled ? "on" : "off") });
