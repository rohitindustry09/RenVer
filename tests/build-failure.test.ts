import { describe, expect, it } from "vitest";
import { explainBuildFailure } from "@/lib/build-failure";

const log = (...lines: string[]) => lines;

describe("explainBuildFailure", () => {
  it("explains a package download that timed out", () => {
    const hint = explainBuildFailure(log("npm error code ETIMEDOUT", "npm error network read ETIMEDOUT", "npm error network This is a problem related to network connectivity."));
    expect(hint).toMatch(/timed out|reach/i);
    expect(hint).toMatch(/dns|internet/i);
    expect(hint).toContain("1.1.1.1");
  });

  it("recognises other network failures", () => {
    expect(explainBuildFailure(log("npm error code EAI_AGAIN"))).toMatch(/internet|dns/i);
    expect(explainBuildFailure(log("npm error code ECONNRESET"))).toMatch(/internet|dns/i);
    expect(explainBuildFailure(log("getaddrinfo ENOTFOUND registry.npmjs.org"))).toMatch(/internet|dns/i);
  });

  it("explains a full disk", () => {
    expect(explainBuildFailure(log("Error: ENOSPC: no space left on device, write"))).toMatch(/disk is full/i);
  });

  it("explains a build that ran out of memory", () => {
    expect(explainBuildFailure(log("FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory"))).toMatch(/memory/i);
  });

  it("explains a dependency conflict and says what to change", () => {
    const hint = explainBuildFailure(log("npm error code ERESOLVE", "npm error ERESOLVE could not resolve"));
    expect(hint).toContain("--legacy-peer-deps");
  });

  it("explains a build that ran into the time limit, and says that what was downloaded is kept", () => {
    const hint = explainBuildFailure(log("#4 sha256:87aaee 24MB / 56MB 280.0s", "docker build timed out after 2400s"));
    expect(hint).toMatch(/too long|time limit/i);
    expect(hint).toMatch(/kept|again/i);
  });

  it("says nothing when it does not recognise the failure", () => {
    expect(explainBuildFailure(log("error TS2304: Cannot find name 'foo'"))).toBeNull();
    expect(explainBuildFailure([])).toBeNull();
  });

  it("prefers the full disk over a network message when both appear", () => {
    expect(explainBuildFailure(log("npm error network read ETIMEDOUT", "ENOSPC: no space left on device"))).toMatch(/disk is full/i);
  });
});
