/** Plain-language reasons for the build failures that have an easy fix. Each one looks for a telltale line in the build log. */

interface Rule {
  test: RegExp;
  hint: string;
}

/** Checked in order: the first match wins, so the more specific causes come first. */
const RULES: Rule[] = [
  {
    test: /ENOSPC|no space left on device/i,
    hint: "The disk is full. Free some space (Settings, Clean up the disk), then deploy again.",
  },
  {
    test: /heap out of memory|exit code: 137|\bOOMKilled\b/i,
    hint: "The build ran out of memory. Close other programs, or give Docker more memory (Docker Desktop, Settings, Resources), then deploy again.",
  },
  {
    test: /docker build timed out after/i,
    hint: "The build took longer than its time limit, usually because downloads were very slow. What was already downloaded is kept, so deploy again and it carries on from there. A faster connection, or Docker DNS and registry mirror settings, speeds it up.",
  },
  {
    test: /ERESOLVE/,
    hint: "The project's packages conflict with each other (peer dependencies). In Build and Output Settings, change the install command to: npm ci --legacy-peer-deps",
  },
  {
    test: /\b(ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENOTFOUND|ESOCKETTIMEDOUT)\b|network connectivity|network read/i,
    hint:
      'A download timed out: Docker could not reach the package registry reliably (slow or interrupted internet, or a DNS problem). Check the internet connection and deploy again. If it keeps happening, give Docker DNS servers (Docker Desktop, Settings, Docker Engine, add "dns": ["1.1.1.1", "8.8.8.8"]).',
  },
];

/** The reason for a failed build, in plain words, or null when the log shows nothing that is recognised. */
export function explainBuildFailure(lines: readonly string[]): string | null {
  const text = lines.join("\n");
  return RULES.find((rule) => rule.test.test(text))?.hint ?? null;
}
