import { failFrom, ok } from "@/lib/api";
import { aiOverview, ollamaJobs } from "@/lib/ollama-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Everything the Local AI page shows. Needs a panel sign-in (the guard enforces it). */
export async function GET() {
  try {
    return ok({ ...(await aiOverview()), jobs: ollamaJobs().list() });
  } catch (error) {
    return failFrom(error, 500);
  }
}
