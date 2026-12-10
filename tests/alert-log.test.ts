import { describe, expect, it } from "vitest";
import type { Alert } from "@/lib/alerts";
import { describeAlertChanges } from "@/lib/alert-log";

const alert = (id: string, severity: Alert["severity"] = "warning"): Alert => ({ id, severity, title: `Title ${id}`, detail: `Detail ${id}` });

describe("describeAlertChanges", () => {
  it("prints each new problem once, with its severity", () => {
    const first = describeAlertChanges([], [alert("a", "error"), alert("b")]);
    expect(first.lines).toEqual(["[renver] ALERT (error): Title a - Detail a", "[renver] ALERT (warning): Title b - Detail b"]);
    expect(first.activeIds).toEqual(["a", "b"]);
    expect(describeAlertChanges(first.activeIds, [alert("a", "error"), alert("b")]).lines).toEqual([]);
  });

  it("says when a problem has gone away", () => {
    const result = describeAlertChanges(["a", "b"], [alert("b")]);
    expect(result.lines).toEqual(["[renver] resolved: a"]);
    expect(result.activeIds).toEqual(["b"]);
  });

  it("does not print informational notes", () => {
    expect(describeAlertChanges([], [alert("a", "info")])).toEqual({ lines: [], activeIds: [] });
  });
});
