import { describe, expect, it } from "vitest";
import { volumesToAdopt } from "@/lib/adopt-data";

const vols = [
  { name: "v-uploads", path: "/app/uploads" },
  { name: "v-data", path: "/app/data" },
];

describe("volumesToAdopt", () => {
  it("copies the old container's files into saved folders that are new (their volume does not exist yet)", () => {
    expect(volumesToAdopt(vols, new Set(["v-data"]), "old-container", false)).toEqual([{ name: "v-uploads", path: "/app/uploads" }]);
  });

  it("copies nothing for folders that already have their volume", () => {
    expect(volumesToAdopt(vols, new Set(["v-uploads", "v-data"]), "old-container", false)).toEqual([]);
  });

  it("copies nothing on a first deploy, when there is no old container", () => {
    expect(volumesToAdopt(vols, new Set(), null, false)).toEqual([]);
  });

  it("copies nothing on a clean deploy, which starts empty on purpose", () => {
    expect(volumesToAdopt(vols, new Set(), "old-container", true)).toEqual([]);
  });
});
