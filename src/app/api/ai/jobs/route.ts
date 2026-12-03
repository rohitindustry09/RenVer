import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { ollamaJobs } from "@/lib/ollama-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The installs and downloads in progress or just finished. The page polls this, so it survives a reload. */
export async function GET() {
  return ok({ jobs: ollamaJobs().list() });
}

/** Body: `{ "id": "pull:gemma3:1b" }`. Stops a download or install. */
async function handlePOST(request: Request) {
  try {
    const body = (await request.json()) as { id?: unknown };
    if (typeof body.id !== "string") return fail("Say which job to cancel.", 400);
    return ollamaJobs().cancel(body.id) ? ok({ cancelled: true }) : fail("That job is not running.", 404);
  } catch (error) {
    return failFrom(error, 400);
  }
}

export const POST = audited("ai.cancel", handlePOST, { detail: (b) => String(b.id ?? "") });
