import { describe, expect, it } from "vitest";
import { CallStateCursor } from "./callStateCursor";

describe("CallStateCursor", () => {
  it("drops a same-seq retry even when another call is interleaved", () => {
    const cursor = new CallStateCursor();

    expect(cursor.accept("call-a", 3)).toBe(true);
    expect(cursor.accept("call-b", 1)).toBe(true);
    expect(cursor.accept("call-a", 3)).toBe(false);
    expect(cursor.lastSeq("call-a")).toBe(3);
    expect(cursor.accept("call-a", 4)).toBe(true);
  });

  it("keeps ended-frame retries deduplicated across other calls", () => {
    const cursor = new CallStateCursor();

    expect(cursor.accept("ended-call", 8)).toBe(true);
    expect(cursor.accept("other-call", 2)).toBe(true);
    expect(cursor.accept("ended-call", 8)).toBe(false);
    expect(cursor.accept("ended-call", 7)).toBe(false);
  });

  it("bounds retained call ids without breaking the newest cursor", () => {
    const cursor = new CallStateCursor(2);

    expect(cursor.accept("call-a", 1)).toBe(true);
    expect(cursor.accept("call-b", 1)).toBe(true);
    expect(cursor.accept("call-c", 1)).toBe(true);
    expect(cursor.accept("call-c", 1)).toBe(false);
    expect(cursor.accept("call-a", 1)).toBe(true);
  });
});
