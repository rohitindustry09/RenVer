import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { startOllamaInstall } from "@/lib/ollama-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isAdmin = (): boolean => (typeof process.getuid === "function" ? process.getuid() === 0 : true);

/** Body: `{ "kind": "install" | "repair" }`. Runs in the background; follow it on /api/ai/jobs. */
async function handlePOST(request: Request) {
  try {
    const body = (await request.json()) as { kind?: unknown };
    if (body.kind !== "install" && body.kind !== "repair") return fail('Kind must be "install" or "repair".', 400);
    const result = startOllamaInstall(body.kind, isAdmin());
    return result.ok ? ok({ started: true }, 202) : fail(result.error, result.status);
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const POST = audited("ai.install", handlePOST, { detail: (b) => String(b.kind ?? "") });
