import { describe, expect, it } from "vitest";

import { RestReplyProvider, WsReplyProvider } from "../providers/index.js";
import { resolveMonitorReplyProvider } from "./monitor.js";

describe("resolveMonitorReplyProvider", () => {
  it("returns undefined when no provider is configured", () => {
    expect(resolveMonitorReplyProvider({ channels: {} } as never)).toBeUndefined();
    expect(
      resolveMonitorReplyProvider({
        channels: { "openclaw-weixin": { provider: { type: "openclaw" } } },
      } as never),
    ).toBeUndefined();
  });

  it("resolves a REST provider from the raw channel section", () => {
    const provider = resolveMonitorReplyProvider({
      channels: {
        "openclaw-weixin": { provider: { type: "rest", endpoint: "http://localhost:8080/chat" } },
      },
    } as never);

    expect(provider).toBeInstanceOf(RestReplyProvider);
  });

  it("resolves a WebSocket provider from the raw channel section", () => {
    const provider = resolveMonitorReplyProvider({
      channels: {
        "openclaw-weixin": {
          provider: { type: "ws", endpoint: "ws://localhost:8080/ws", authMode: "both" },
        },
      },
    } as never);

    expect(provider).toBeInstanceOf(WsReplyProvider);
  });
});
