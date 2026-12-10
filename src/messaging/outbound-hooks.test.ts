import { afterEach, describe, expect, it, vi } from "vitest";

const hookParams = {
  to: "user@im.wechat",
  content: "hello",
  success: true,
  accountId: "account-1",
};

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("openclaw/plugin-sdk/hook-runtime");
  vi.doUnmock("openclaw/plugin-sdk/plugin-runtime");
});

describe("outbound hooks", () => {
  it("returns the original text when no hook runtime is available", async () => {
    vi.doMock("openclaw/plugin-sdk/hook-runtime", () => {
      throw new Error("hook runtime unavailable");
    });
    vi.doMock("openclaw/plugin-sdk/plugin-runtime", () => {
      throw new Error("plugin runtime unavailable");
    });

    const { applyWeixinMessageSendingHook } = await import("./outbound-hooks.js");
    const result = await applyWeixinMessageSendingHook({ to: "user@im.wechat", text: "hello" });

    expect(result).toEqual({ cancelled: false, text: "hello" });
  });

  it("reports cancellation when the hook runner cancels", async () => {
    vi.doMock("openclaw/plugin-sdk/hook-runtime", () => ({}));
    vi.doMock("openclaw/plugin-sdk/plugin-runtime", () => ({
      getGlobalHookRunner: () => ({
        hasHooks: () => true,
        runMessageSending: async () => ({ cancel: true }),
      }),
    }));

    const { applyWeixinMessageSendingHook } = await import("./outbound-hooks.js");
    const result = await applyWeixinMessageSendingHook({ to: "user@im.wechat", text: "hello" });

    expect(result).toEqual({ cancelled: true, text: "hello" });
  });

  it("never rejects message_sent emission when the hook runner throws", async () => {
    vi.doMock("openclaw/plugin-sdk/hook-runtime", () => ({}));
    vi.doMock("openclaw/plugin-sdk/plugin-runtime", () => ({
      getGlobalHookRunner: () => {
        throw new Error("boom");
      },
    }));

    const { emitWeixinMessageSent } = await import("./outbound-hooks.js");

    await expect(emitWeixinMessageSent(hookParams)).resolves.toBeUndefined();
  });
});
