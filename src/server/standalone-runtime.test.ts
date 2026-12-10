import { describe, expect, it } from "vitest";

import { createStandaloneChannelRuntime } from "./standalone-runtime.js";

describe("standalone channel runtime", () => {
  it("exposes the command authorization predicate the inbound pipeline calls", () => {
    const runtime = createStandaloneChannelRuntime();
    expect(typeof runtime.commands.shouldComputeCommandAuthorized).toBe("function");
    // Pure function, no gateway: a slash command is a command regardless of config.
    expect(runtime.commands.shouldComputeCommandAuthorized("/echo hi", {} as never)).toBe(true);
    expect(runtime.commands.shouldComputeCommandAuthorized("hello", {} as never)).toBe(false);
  });

  it("saves media buffers to a temp directory with the SavedMedia shape", async () => {
    const runtime = createStandaloneChannelRuntime();
    const saved = await runtime.media.saveMediaBuffer(
      Buffer.from("hello"),
      "text/plain",
      "inbound",
    );
    expect(saved).toMatchObject({ size: 5, contentType: "text/plain" });
    expect(saved.path.endsWith(".plain")).toBe(true);
    expect(saved.id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("refuses gateway-only surfaces instead of silently no-oping", () => {
    const runtime = createStandaloneChannelRuntime();
    expect(() => runtime.routing.resolveAgentRoute).toThrow(/gateway-only/);
    expect(() => runtime.session.recordInboundSession).toThrow(/gateway-only/);
    expect(() => runtime.reply.dispatchReplyFromConfig).toThrow(/gateway-only/);
  });
});
