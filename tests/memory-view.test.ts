import { describe, expect, it } from "vitest";
import { memoryBreakdown } from "@/lib/memory-view";

describe("memoryBreakdown", () => {
  it("splits the machine's real memory use into apps, databases and everything else", () => {
    expect(memoryBreakdown({ serverUsedMB: 6800, appsMB: 594, databasesMB: 63 })).toEqual({ appsMB: 594, databasesMB: 63, otherMB: 6143 });
  });

  it("never reports negative memory when the readings disagree", () => {
    expect(memoryBreakdown({ serverUsedMB: 500, appsMB: 594, databasesMB: 63 }).otherMB).toBe(0);
  });
});
