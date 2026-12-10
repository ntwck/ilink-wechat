import { afterEach, describe, expect, it } from "vitest";

import { callbackRegistry, DEFAULT_ENTRY_TTL_MS } from "./callback-registry.js";

const baseContext = {
  to: "user@im.wechat",
  baseUrl: "https://example.test",
  token: "token",
  contextToken: "ctx",
  accountId: "account-1",
  cdnBaseUrl: "https://cdn.example.test",
};

describe("callbackRegistry", () => {
  afterEach(() => {
    callbackRegistry.setEntryTtl(DEFAULT_ENTRY_TTL_MS);
  });

  it("keeps an entry readable across multiple gets and preserves cdnBaseUrl", () => {
    callbackRegistry.register("req-multi", baseContext);

    const first = callbackRegistry.get("req-multi");
    const second = callbackRegistry.get("req-multi");

    expect(first?.cdnBaseUrl).toBe(baseContext.cdnBaseUrl);
    expect(second?.to).toBe(baseContext.to);
    callbackRegistry.remove("req-multi");
  });

  it("evicts an entry after its TTL expires", async () => {
    callbackRegistry.setEntryTtl(1);
    callbackRegistry.register("req-expired", baseContext);

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(callbackRegistry.get("req-expired")).toBeUndefined();
  });

  it("removes an entry immediately", () => {
    callbackRegistry.register("req-remove", baseContext);
    callbackRegistry.remove("req-remove");

    expect(callbackRegistry.get("req-remove")).toBeUndefined();
  });
});
