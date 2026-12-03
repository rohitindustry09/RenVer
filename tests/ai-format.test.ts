import { describe, expect, it } from "vitest";
import { describeProgress, formatEta } from "@/lib/ai-format";

describe("formatEta", () => {
  it.each([
    [5, "5 s"],
    [75, "1 min 15 s"],
    [3600, "1 h 0 min"],
    [3725, "1 h 2 min"],
  ])("%s seconds reads as %s", (seconds, text) => expect(formatEta(seconds)).toBe(text));

  it("says nothing for an unknown time", () => {
    expect(formatEta(undefined)).toBe("");
    expect(formatEta(-1)).toBe("");
  });
});

describe("describeProgress", () => {
  it("shows percent, size, speed and time left", () => {
    const text = describeProgress({ phase: "pulling", text: "", percent: 45, completedBytes: 1_200_000_000, totalBytes: 2_600_000_000, speedBytesPerSec: 5_300_000, etaSeconds: 257 });
    expect(text).toContain("45%");
    expect(text).toContain("5.1 MB/s");
    expect(text).toContain("4 min 17 s left");
  });

  it("falls back to the phase text when there are no numbers", () => {
    expect(describeProgress({ phase: "verifying", text: "verifying sha256 digest" })).toBe("verifying sha256 digest");
  });

  it("is empty without progress", () => {
    expect(describeProgress(null)).toBe("");
  });
});
