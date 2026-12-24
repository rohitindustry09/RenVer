import { fail, failFrom, ok } from "@/lib/api";
import { audited } from "@/lib/audited";
import { claudeRunner } from "@/lib/claude-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TEST_PROMPT = "Reply with one short friendly sentence.";

/** One tiny question through the locked-down Claude Code, to prove it is installed, signed in and answering. */
async function handlePOST() {
  try {
    const result = await claudeRunner().ask(null, TEST_PROMPT);
    return result.ok ? ok({ reply: result.text, ms: result.ms }) : fail(result.error, 502);
  } catch (error) {
    return failFrom(error, 500);
  }
}

export const POST = audited("ai.claude.test", handlePOST);
