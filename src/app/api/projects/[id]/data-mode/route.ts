import { audited } from "@/lib/audited";
import { fail, failFrom, ok } from "@/lib/api";
import { getProject, updateProjectKeepData } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** Whether deploys keep the saved folders' files (the default) or start clean every time. */
export async function GET(_request: Request, { params }: Context) {
  const project = getProject((await params).id);
  if (!project) return fail("Project not found.", 404);
  return ok({ keepData: project.config.keepData !== false, saved: project.config.storage ?? [] });
}

/** Body: `{ "keepData": true | false }`. It applies from the next deploy; nothing is deleted by changing it. */
async function handlePUT(request: Request, { params }: Context) {
  try {
    const project = getProject((await params).id);
    if (!project) return fail("Project not found.", 404);
    const body = (await request.json()) as { keepData?: unknown };
    if (typeof body.keepData !== "boolean") return fail("Choose keep data or clean deploy.", 400);
    updateProjectKeepData(project.id, body.keepData);
    return ok({ keepData: body.keepData });
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const PUT = audited("project.data-mode", handlePUT, { detail: (b) => (b.keepData === false ? "clean deploys" : "keep data") });
