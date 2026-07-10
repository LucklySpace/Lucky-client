import { describe, expect, it } from "vitest";
import { unwrapGroupMembers } from "./groupCommand";

describe("unwrapGroupMembers", () => {
  it("兼容后端 Map 形态", () => {
    const out = unwrapGroupMembers({
      members: {
        "10001": { name: "Alice", role: 0 },
        "10002": { userId: "10002", alias: "Bob", mute: 1 },
      },
    });

    expect(out["10001"]).toMatchObject({ userId: "10001", name: "Alice", role: 0 });
    expect(out["10002"]).toMatchObject({ userId: "10002", name: "Bob", alias: "Bob", mute: 1 });
  });

  it("兼容后端数组形态", () => {
    const out = unwrapGroupMembers({
      members: [
        { userId: "10003", name: "Carol", joinTime: 1710000000000 },
        { userId: 10004, alias: "Dan", muteEndTime: 1710000001000 },
      ],
    });

    expect(out["10003"]).toMatchObject({ userId: "10003", name: "Carol", joinTime: 1710000000000 });
    expect(out["10004"]).toMatchObject({ userId: "10004", name: "Dan", muteEndTime: 1710000001000 });
  });

  it("兼容直接数组形态", () => {
    const out = unwrapGroupMembers([{ userId: "10005", name: "Eve" }]);

    expect(out["10005"]).toMatchObject({ userId: "10005", name: "Eve" });
  });
});
