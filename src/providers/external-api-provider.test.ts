import { afterEach, describe, expect, it, vi } from "vitest";

import { RestReplyProvider, WsReplyProvider } from "./external-api-provider.js";

const request = {
  from: "user@im.wechat",
  body: "hello",
  accountId: "account-1",
};

type Captured = { url: string; frames: string[] };

function installFakeWebSocket(frames: Captured[]): void {
  class FakeWebSocket {
    onopen: (() => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;

    constructor(url: string) {
      const captured: Captured = { url, frames: [] };
      frames.push(captured);
      queueMicrotask(() => {
        this.onopen?.();
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ text: "ok" }) }));
      });
    }

    send(data: string): void {
      frames[frames.length - 1].frames.push(data);
    }

    close(): void {
      // no-op for the fake
    }
  }

  vi.stubGlobal("WebSocket", FakeWebSocket);
}

describe("WsReplyProvider authMode", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("puts the token in the URL for query mode", async () => {
    const frames: Captured[] = [];
    installFakeWebSocket(frames);
    const provider = new WsReplyProvider({
      type: "ws",
      endpoint: "ws://localhost:8080/ws",
      authToken: "secret",
      authMode: "query",
    });

    await provider.generateReply(request);

    expect(frames[0].url).toContain("token=secret");
    expect(JSON.parse(frames[0].frames[0]).authToken).toBeUndefined();
  });

  it("puts the token in the payload for message mode", async () => {
    const frames: Captured[] = [];
    installFakeWebSocket(frames);
    const provider = new WsReplyProvider({
      type: "ws",
      endpoint: "ws://localhost:8080/ws",
      authToken: "secret",
      authMode: "message",
    });

    await provider.generateReply(request);

    expect(frames[0].url).not.toContain("token=");
    expect(JSON.parse(frames[0].frames[0]).authToken).toBe("secret");
  });

  it("sends the token in both places for both mode", async () => {
    const frames: Captured[] = [];
    installFakeWebSocket(frames);
    const provider = new WsReplyProvider({
      type: "ws",
      endpoint: "ws://localhost:8080/ws",
      authToken: "secret",
      authMode: "both",
    });

    await provider.generateReply(request);

    expect(frames[0].url).toContain("token=secret");
    expect(JSON.parse(frames[0].frames[0]).authToken).toBe("secret");
  });

  it("omits the token everywhere when it is blank", async () => {
    const frames: Captured[] = [];
    installFakeWebSocket(frames);
    const provider = new WsReplyProvider({
      type: "ws",
      endpoint: "ws://localhost:8080/ws",
      authToken: "   ",
      authMode: "both",
    });

    await provider.generateReply(request);

    expect(frames[0].url).not.toContain("token=");
    expect(JSON.parse(frames[0].frames[0]).authToken).toBeUndefined();
  });
});

describe("RestReplyProvider empty-reply handling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function stubFetch(body: string, status = 200): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status, headers: { "Content-Type": "application/json" } })),
    );
  }

  it("returns nothing to send when the provider replies with an empty text field", async () => {
    stubFetch(JSON.stringify({ text: "" }));
    const provider = new RestReplyProvider({ type: "rest", endpoint: "http://localhost/chat" });

    const response = await provider.generateReply({ from: "u", body: "hi", accountId: "a" });

    expect(response.text).toBeUndefined();
    expect(response.mediaUrl).toBeUndefined();
    expect(response.pendingCallbackId).toBeUndefined();
  });

  it("still uses the fallback when no reply field is present at all", async () => {
    stubFetch(JSON.stringify({ somethingElse: 1 }));
    const provider = new RestReplyProvider({
      type: "rest",
      endpoint: "http://localhost/chat",
      fallbackMessage: "FAILED",
    });

    const response = await provider.generateReply({ from: "u", body: "hi", accountId: "a" });

    expect(response.text).toBe("FAILED [FB-7]");
  });

  it("returns the reply text when one is present", async () => {
    stubFetch(JSON.stringify({ text: "hello" }));
    const provider = new RestReplyProvider({ type: "rest", endpoint: "http://localhost/chat" });

    const response = await provider.generateReply({ from: "u", body: "hi", accountId: "a" });

    expect(response.text).toBe("hello");
  });
});
