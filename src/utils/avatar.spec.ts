import { describe, expect, it } from "vitest";
import { getAvatarUploadPath, getPersistableAvatarUrl, isEphemeralAvatarUrl } from "./avatar";

describe("avatar url persistence guards", () => {
  it("identifies browser-local avatar preview urls", () => {
    expect(isEphemeralAvatarUrl("blob:http://localhost:1420/374fe828-d170-4e7a-972d-46d5dfacc50e")).toBe(true);
    expect(isEphemeralAvatarUrl("data:image/png;base64,AAAA")).toBe(true);
    expect(isEphemeralAvatarUrl("https://oss.example.com/avatar.png")).toBe(false);
  });

  it("only returns persistable avatar urls", () => {
    expect(getPersistableAvatarUrl(" blob:http://localhost:1420/a ")).toBeUndefined();
    expect(getPersistableAvatarUrl(" https://oss.example.com/avatar.png ")).toBe("https://oss.example.com/avatar.png");
  });

  it("extracts the oss upload path from supported response shapes", () => {
    expect(getAvatarUploadPath({ path: "https://oss.example.com/avatar.png" })).toBe("https://oss.example.com/avatar.png");
    expect(getAvatarUploadPath({ url: "https://oss.example.com/avatar.png" })).toBe("https://oss.example.com/avatar.png");
    expect(getAvatarUploadPath({ path: "blob:http://localhost:1420/a" })).toBeUndefined();
  });
});
