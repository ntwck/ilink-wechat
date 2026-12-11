import { describe, expect, it, vi, beforeEach } from "vitest";

const sendMessageWeixin = vi.fn(async () => ({ messageId: "m1" }));
const sendWeixinMediaFile = vi.fn(async () => ({ messageId: "m2" }));

vi.mock("./send.js", async () => {
  const actual = await vi.importActual<typeof import("./send.js")>("./send.js");
  return { ...actual, sendMessageWeixin };
});
vi.mock("./send-media.js", () => ({ sendWeixinMediaFile }));

// Hook behaviour is switched per-test through this flag rather than by re-importing
// the module: `vi.resetModules()` would hand the dispatch code a second callback
// registry instance, and the assertions would then look at the wrong one.
const hookState = { cancelled: false };
vi.mock("./outbound-hooks.js", () => ({
  applyWeixinMessageSendingHook: async (p: { text: string }) => ({
    cancelled: hookState.cancelled,
    text: hookState.cancelled ? "" : p.text,
  }),
  emitWeixinMessageSent: () => undefined,
}));

const { dispatchToExternalProvider } = await import("./external-provider-dispatch.js");

function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    Body: "hello",
    From: "user@im.wechat",
    To: "user@im.wechat",
    AccountId: "acc",
    OriginatingChannel: "openclaw-weixin" as const,
    OriginatingTo: "user@im.wechat",
    MessageSid: "1",
    Provider: "openclaw-weixin" as const,
    ChatType: "direct" as const,
    context_token: "ctx-token",
    ...overrides,
  } as never;
}

const depsBase = {
  accountId: "acc",
  baseUrl: "https://example.invalid",
  cdnBaseUrl: "https://cdn.invalid",
  token: "tok",
  log: () => undefined,
  errLog: () => undefined,
};

const message = {
  from_user_id: "user@im.wechat",
  create_time_ms: Date.now(),
  item_list: [{ type: 1, text_item: { text: "hello" } }],
} as never;

beforeEach(() => {
  sendMessageWeixin.mockClear();
  sendWeixinMediaFile.mockClear();
});

describe("dispatchToExternalProvider", () => {
  it("sends the provider's text reply", async () => {
    await dispatchToExternalProvider(message, makeCtx(), {
      ...depsBase,
      replyProvider: {
        type: "rest",
        generateReply: async () => ({ text: "hi there" }),
      },
    });

    expect(sendMessageWeixin).toHaveBeenCalledTimes(1);
    const call = sendMessageWeixin.mock.calls[0][0] as { to: string; text: string };
    expect(call.to).toBe("user@im.wechat");
    expect(call.text).toBe("hi there");
  });

  it("sends nothing when the provider returns an empty reply", async () => {
    await dispatchToExternalProvider(message, makeCtx(), {
      ...depsBase,
      replyProvider: { type: "rest", generateReply: async () => ({}) },
    });

    expect(sendMessageWeixin).not.toHaveBeenCalled();
    expect(sendWeixinMediaFile).not.toHaveBeenCalled();
  });

  it("forwards a quoted message as a structured field", async () => {
    let seen: { quoted?: unknown } = {};
    const ctx = makeCtx({
      ReplyToId: "svr-42",
      ReplyToBody: "original text",
      ReplyToQuoteText: "original",
      ReplyToIsQuote: true,
    });

    await dispatchToExternalProvider(message, ctx, {
      ...depsBase,
      replyProvider: {
        type: "rest",
        generateReply: async (req: { quoted?: unknown }) => {
          seen = req;
          return { text: "ok" };
        },
      },
    });

    expect(seen.quoted).toMatchObject({
      messageId: "svr-42",
      body: "original",
      quoteText: "original",
    });
  });

  it("marks a quote carried inline by the message as inline", async () => {
    let seen: { quoted?: { inline?: boolean } } = {};
    const inlineQuoted = {
      ...(message as object),
      item_list: [
        {
          type: 1,
          text_item: { text: "hello" },
          ref_msg: {
            svr_id: "svr-7",
            message_item: { type: 1, text_item: { text: "inline original" } },
          },
        },
      ],
    } as never;
    const ctx = makeCtx({ ReplyToId: "svr-7", ReplyToBody: "inline original", ReplyToIsQuote: true });

    await dispatchToExternalProvider(inlineQuoted, ctx, {
      ...depsBase,
      replyProvider: {
        type: "rest",
        generateReply: async (req: { quoted?: { inline?: boolean } }) => {
          seen = req;
          return { text: "ok" };
        },
      },
    });

    expect(seen.quoted?.inline).toBe(true);
  });

  it("marks a quote resolved from the cache (no inline body) as not inline", async () => {
    let seen: { quoted?: { inline?: boolean } } = {};
    const idOnlyQuoted = {
      ...(message as object),
      item_list: [{ type: 1, text_item: { text: "hello" }, ref_msg: { svr_id: "svr-9" } }],
    } as never;
    // ReplyToBody came from resolveStoredQuoteContext, not from the reference.
    const ctx = makeCtx({
      ReplyToId: "svr-9",
      ReplyToBody: "cached original",
      ReplyToIsQuote: true,
    });

    await dispatchToExternalProvider(idOnlyQuoted, ctx, {
      ...depsBase,
      replyProvider: {
        type: "rest",
        generateReply: async (req: { quoted?: { inline?: boolean } }) => {
          seen = req;
          return { text: "ok" };
        },
      },
    });

    expect(seen.quoted?.inline).toBe(false);
  });

  it("does not send a reply when the hook cancels the outbound message", async () => {
    hookState.cancelled = true;
    try {
      await dispatchToExternalProvider(message, makeCtx(), {
        ...depsBase,
        replyProvider: { type: "rest", generateReply: async () => ({ text: "blocked" }) },
      });
    } finally {
      hookState.cancelled = false;
    }

    expect(sendMessageWeixin).not.toHaveBeenCalled();
  });

  it("registers async callbacks instead of sending inline", async () => {
    const { callbackRegistry } = await import("../providers/callback-registry.js");

    await dispatchToExternalProvider(message, makeCtx(), {
      ...depsBase,
      replyProvider: {
        type: "rest",
        generateReply: async (req: { onAsyncRequestId?: (id: string) => void }) => {
          req.onAsyncRequestId?.("cb-test-1");
          return { pendingCallbackId: "cb-test-1" };
        },
      },
    });

    expect(sendMessageWeixin).not.toHaveBeenCalled();
    expect(callbackRegistry.get("cb-test-1")).toMatchObject({ to: "user@im.wechat" });
    callbackRegistry.remove("cb-test-1");
  });
});
