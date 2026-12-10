import { describe, expect, it } from "vitest";

import { createReplyProvider, RestReplyProvider, WsReplyProvider } from "./index.js";

describe("createReplyProvider", () => {
  it("returns undefined for the default openclaw provider", () => {
    expect(createReplyProvider(undefined)).toBeUndefined();
    expect(createReplyProvider({ type: "openclaw" })).toBeUndefined();
  });

  it("creates a REST provider", () => {
    const provider = createReplyProvider({ type: "rest", endpoint: "http://localhost:8080/chat" });
    expect(provider).toBeInstanceOf(RestReplyProvider);
  });

  it("creates a WebSocket provider and forwards authMode", () => {
    const provider = createReplyProvider({
      type: "ws",
      endpoint: "ws://localhost:8080/ws",
      authToken: "secret",
      authMode: "message",
    });

    expect(provider).toBeInstanceOf(WsReplyProvider);
    expect((provider as unknown as { cfg: { authMode?: string } }).cfg.authMode).toBe("message");
  });

  it("rejects an unknown provider type", () => {
    expect(() => createReplyProvider({ type: "nope" })).toThrow(/Unknown provider type/);
  });

  it("rejects a provider without an endpoint", () => {
    expect(() => createReplyProvider({ type: "rest" })).toThrow(/endpoint/);
  });
});
