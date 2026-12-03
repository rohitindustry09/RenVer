import { NextResponse } from "next/server";
import { ok } from "@/lib/api";
import { publicAiStatus } from "@/lib/ollama-live";
import { createFailureLimiter, clientKey } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_REQUESTS_PER_MINUTE = 60;
const WINDOW_MS = 60_000;
const limiter = createFailureLimiter({ max: MAX_REQUESTS_PER_MINUTE, windowMs: WINDOW_MS });

/**
 * Whether local AI is ready, for the apps that use it: `{ installed, running, url, defaultModel, models }`. The guard lets
 * a request through without a sign-in only when it comes from this machine or a Docker container (see ollama-access.ts);
 * anything else needs the panel login. It holds no paths, keys or system details, and is limited to 60 calls a minute.
 */
export async function GET(request: Request) {
  const key = clientKey(request.headers);
  const wait = limiter.retryAfterSeconds(key);
  if (wait > 0) {
    return NextResponse.json({ success: false, error: "Too many requests." }, { status: 429, headers: { "Retry-After": String(wait) } });
  }
  limiter.recordFailure(key);
  return ok(await publicAiStatus());
}
