import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetFetch, apiPostFetch, readVerifyCode } = vi.hoisted(() => ({
  apiGetFetch: vi.fn(),
  apiPostFetch: vi.fn(),
  readVerifyCode: vi.fn(),
}));

vi.mock("../util/logger.js", () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../api/api.js", () => ({
  apiGetFetch,
  apiPostFetch,
  getPluginVersion: () => "test",
}));
vi.mock("./accounts.js", () => ({
  listIndexedWeixinAccountIds: () => [],
  loadWeixinAccount: () => undefined,
  loadConfigAcctwebBaseUrl: () => undefined,
  loadConfigAcctwebProxy: () => undefined,
  loadConfigRouteTag: () => undefined,
  loadConfigPromptBindOwner: () => false,
  loadConfigVerifyPin: () => false,
}));
vi.mock("qrcode-terminal", () => ({ default: { generate: vi.fn() } }));

import { startWeixinLoginWithQr, waitForWeixinLogin } from "./login-qr.js";

beforeEach(() => {
  apiGetFetch.mockReset();
  apiPostFetch.mockReset();
  readVerifyCode.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Start a real login session so waitForWeixinLogin has an active entry to poll. */
async function startSession(accountId: string): Promise<string> {
  // fetchQRCode uses the injected fetchImpl, which must answer like a Response.
  const fetchImpl = vi.fn(async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        qrcode: "qr-wire",
        qrcode_img_content: "https://ilinkai.weixin.qq.com/ilink/q/qr-wire",
      }),
  }));
  const started = await startWeixinLoginWithQr({
    apiBaseUrl: "https://ilinkai.weixin.qq.com",
    accountId,
    io: {
      readLine: async () => "",
      fetchImpl,
      nowMs: () => 1_700_000_000_000,
      sleep: async () => {},
      write: () => {},
    },
  });
  if (!started.qrcodeUrl) throw new Error(`session failed: ${started.message}`);
  return started.sessionKey;
}

describe("waitForWeixinLogin verify-code wiring", () => {
  it("routes confirmed_but_need_verifycode into the PIN prompt and resends the code", async () => {
    const sessionKey = await startSession("wire-pin");

    // The server reports the confirmed-but-needs-PIN status once, the caller types
    // a code, then the confirmation lands.
    apiGetFetch
      .mockResolvedValueOnce(JSON.stringify({ status: "confirmed_but_need_verifycode" }))
      .mockResolvedValueOnce(
        JSON.stringify({
          status: "confirmed",
          bot_token: "bot-token",
          ilink_bot_id: "wire-pin@im.bot",
          ilink_user_id: "owner@im.wechat",
          baseurl: "https://ilinkai.weixin.qq.com",
        }),
      );

    // Stand in for the operator typing the digits (the loop reads stdin directly).
    readVerifyCode.mockResolvedValueOnce("123456");
    const stdinSpy = vi
      .spyOn(process.stdin, "on")
      .mockImplementation((_event: string, listener: (...args: unknown[]) => void) => {
        listener(Buffer.from("123456\n"));
        return process.stdin;
      });
    vi.spyOn(process.stdin, "resume").mockReturnValue(process.stdin);
    vi.spyOn(process.stdin, "pause").mockReturnValue(process.stdin);
    vi.spyOn(process.stdin, "setEncoding").mockReturnValue(process.stdin);
    vi.spyOn(process.stdin, "removeListener").mockReturnValue(process.stdin);

    try {
      const result = await waitForWeixinLogin({
        sessionKey,
        apiBaseUrl: "https://ilinkai.weixin.qq.com",
        timeoutMs: 5_000,
        botType: "test",
      });

      // The PIN was collected from the terminal ...
      expect(stdinSpy).toHaveBeenCalled();
      // ... and the next poll carried it back to the server.
      const firstPoll = String(apiGetFetch.mock.calls[0][0].endpoint);
      const secondPoll = String(apiGetFetch.mock.calls[1][0].endpoint);
      expect(firstPoll).not.toContain("verify_code=");
      expect(secondPoll).toContain("verify_code=123456");

      expect(result.connected).toBe(true);
      expect(result.botToken).toBe("bot-token");
      expect(result.accountId).toBe("wire-pin@im.bot");
    } finally {
      vi.restoreAllMocks();
    }
  }, 15_000);

  it("does not prompt for a code on an ordinary scanned status", async () => {
    const sessionKey = await startSession("wire-no-pin");

    apiGetFetch
      .mockResolvedValueOnce(JSON.stringify({ status: "scaned" }))
      .mockResolvedValueOnce(
        JSON.stringify({
          status: "confirmed",
          bot_token: "t2",
          ilink_bot_id: "wire-no-pin@im.bot",
          ilink_user_id: "owner@im.wechat",
        }),
      );

    const stdinSpy = vi.spyOn(process.stdin, "on");

    try {
      const result = await waitForWeixinLogin({
        sessionKey,
        apiBaseUrl: "https://ilinkai.weixin.qq.com",
        timeoutMs: 5_000,
        botType: "test",
      });
      expect(stdinSpy).not.toHaveBeenCalled();
      expect(String(apiGetFetch.mock.calls[1][0].endpoint)).not.toContain("verify_code=");
      expect(result.connected).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  }, 15_000);
});
