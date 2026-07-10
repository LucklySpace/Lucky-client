import { beforeAll, describe, expect, it, vi } from "vitest";

type UseChatInputModule = typeof import("@/hooks/useChatInput");
type I18nModule = typeof import("@/i18n");

let useChatInputModule: UseChatInputModule;
let i18nModule: I18nModule;

describe("useChatInput draft preview", () => {
  beforeAll(async () => {
    const memoryStorage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      clear: () => memoryStorage.clear(),
      getItem: (key: string) => memoryStorage.get(key) ?? null,
      key: (index: number) => Array.from(memoryStorage.keys())[index] ?? null,
      removeItem: (key: string) => memoryStorage.delete(key),
      setItem: (key: string, value: string) => memoryStorage.set(key, value),
      get length() {
        return memoryStorage.size;
      }
    });

    [i18nModule, useChatInputModule] = await Promise.all([
      import("@/i18n"),
      import("@/hooks/useChatInput")
    ]);
  });

  it("builds plain text draft previews from editor html", () => {
    i18nModule.globalI18n.global.setLocaleMessage("en-US", {
      pages: {
        chat: {
          draft: "[Draft]",
          mention: { you: "[You]", all: "@All" },
          preview: {
            image: "[Image]",
            sticker: "[Sticker]",
            video: "[Video]",
            audio: "[Audio]",
            file: "[File]",
            location: "[Location]",
            groupInvite: "[Group Invite]",
            unknown: "[Unknown]"
          }
        }
      }
    });

    const { buildDraftMessagePreview } = useChatInputModule.useChatInput();
    const preview = buildDraftMessagePreview(
      "chat-1",
      '<span class="mention-highlight" data-mention-id="alice">@Alice</span>&nbsp;hello'
    );

    expect(preview).toBe("[Draft] @Alice hello");
    expect(preview).not.toContain("<span");
    expect(preview).not.toContain("mention-highlight");
  });
});
