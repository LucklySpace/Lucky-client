import { describe, expect, it } from "vitest";
import { compareReleaseVersion } from "./releaseVersion";

describe("compareReleaseVersion", () => {
  it("compares numeric segments without lexicographic errors", () => {
    expect(compareReleaseVersion("1.10.0", "1.9.0")).toBe(1);
    expect(compareReleaseVersion("v1.2", "1.2.0")).toBe(0);
  });

  it("follows prerelease precedence and ignores build metadata", () => {
    expect(compareReleaseVersion("1.0.0", "1.0.0-rc.1")).toBe(1);
    expect(compareReleaseVersion("1.0.0-rc.10", "1.0.0-rc.2")).toBe(1);
    expect(compareReleaseVersion("1.0.0+2", "1.0.0+1")).toBe(0);
  });

  it("rejects invalid versions", () => {
    expect(() => compareReleaseVersion("latest", "1.0.0")).toThrow("Invalid release version");
  });
});
