import net from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

const { sendMessageWeixin, sendWeixinMediaFile, downloadRemoteImageToTemp } = vi.hoisted(() => ({
  sendMessageWeixin: vi.fn(async () => ({ messageId: "text-1" })),
  sendWeixinMediaFile: vi.fn(async () => ({ messageId: "media-1" })),
  downloadRemoteImageToTemp: vi.fn(async () => "/tmp/remote-media.png"),
}));

vi.mock("../messaging/send.js", () => ({ sendMessageWeixin }));
vi.mock("../messaging/send-media.js", () => ({ sendWeixinMediaFile }));
vi.mock("../cdn/upload.js", () => ({ downloadRemoteImageToTemp }));

import { callbackRegistry } from "../providers/callback-registry.js";
import { startCallbackServer } from "./callback-server.js";

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("timed out waiting for callback delivery");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("callback server", () => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
    vi.clearAllMocks();
  });

  it("sends every mediaUrls entry and captions only the first", async () => {
    const port = await getFreePort();
    const handle = startCallbackServer({ port, path: "/callback", authToken: "secret" });
    close = () => handle.close();
    callbackRegistry.register("req-media", {
      to: "user@im.wechat",
      baseUrl: "https://example.test",
      token: "token",
      contextToken: "ctx",
      accountId: "account-1",
      cdnBaseUrl: "https://cdn.example.test",
    });

    const response = await fetch(`http://127.0.0.1:${port}/callback`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "secret" },
      body: JSON.stringify({
        requestId: "req-media",
        text: "caption",
        mediaUrls: ["/tmp/a.png", "/tmp/b.png"],
      }),
    });

    expect(response.status).toBe(200);
    await waitFor(() => sendWeixinMediaFile.mock.calls.length === 2);

    const calls = sendWeixinMediaFile.mock.calls as unknown as Array<[{ text: string }]>;
    expect(calls[0][0].text).toBe("caption");
    expect(calls[1][0].text).toBe("");
  });

  it("rejects a callback without the configured auth token", async () => {
    const port = await getFreePort();
    const handle = startCallbackServer({ port, path: "/callback", authToken: "secret" });
    close = () => handle.close();

    const response = await fetch(`http://127.0.0.1:${port}/callback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "req-media", text: "hi" }),
    });

    expect(response.status).toBe(401);
  });
});
