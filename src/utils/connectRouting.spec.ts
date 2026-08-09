// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import { loadWsEndpoints, parseConnectRouting, saveConnectRouting } from "./connectRouting";
import { storage } from "./Storage";

describe("connect routing", () => {
  beforeEach(() => localStorage.clear());

  it("requires the new login routing contract", () => {
    expect(() => parseConnectRouting({ region: "ap-sg" })).toThrow(/wsEndpoint/);
    expect(() => parseConnectRouting({ wsEndpoint: "https://ws.example.com/im" })).toThrow(/wsEndpoint/);
  });

  it("persists and deduplicates server-selected endpoints per user", () => {
    storage.set("userId", "42");
    saveConnectRouting({
      region: "ap-sg",
      wsEndpoint: "wss://ws-sg-01.luckyweb.net/im",
      wsFallbackEndpoints: [
        "wss://ws-sg-01.luckyweb.net/im",
        "wss://ws-sg-02.luckyweb.net/im",
      ],
    });
    expect(loadWsEndpoints("wss://ws.luckyweb.net/im")).toEqual([
      "wss://ws-sg-01.luckyweb.net/im",
      "wss://ws-sg-02.luckyweb.net/im",
      "wss://ws.luckyweb.net/im",
    ]);
  });
});
