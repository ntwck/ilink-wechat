import { describe, expect, it } from "vitest";

import { parseAccounts, resolveAccounts, selectAsyncProvider } from "./account-config.js";
import type { ProviderConfig, StandaloneConfig } from "./account-config.js";

const syncProvider: ProviderConfig = { type: "rest", endpoint: "http://default/chat", mode: "sync" };
const asyncProvider: ProviderConfig = {
  type: "rest",
  endpoint: "http://default-async/chat",
  mode: "async",
  callbackPort: 8765,
};

function resolve(
  cfg: StandaloneConfig,
  allIds: string[],
  tokens: Record<string, string | undefined> = {},
) {
  return resolveAccounts(cfg, {
    allIds,
    loadAccount: (id) => (id in tokens ? { token: tokens[id] } : null),
    normalize: (id) => id.toLowerCase(),
  });
}

describe("parseAccounts", () => {
  it("returns undefined for a missing accounts field", () => {
    const result = parseAccounts(undefined);
    expect(result.ok).toBe(true);
    expect(result.value).toBeUndefined();
  });

  it("rejects a non-object entry", () => {
    const result = parseAccounts([null]);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/accountId/);
  });

  it("rejects an entry without an accountId", () => {
    const result = parseAccounts([{ provider: syncProvider }]);
    expect(result.ok).toBe(false);
  });
});

describe("resolveAccounts", () => {
  it("applies a per-account provider override", () => {
    const override: ProviderConfig = { type: "ws", endpoint: "ws://other" };
    const result = resolve(
      {
        accounts: [{ accountId: "one" }, { accountId: "two", provider: override }],
        provider: syncProvider,
      },
      ["one", "two"],
      { one: "t1", two: "t2" },
    );

    expect(result.ok).toBe(true);
    expect(result.value?.[0].provider).toBe(syncProvider);
    expect(result.value?.[1].provider).toBe(override);
  });

  it("falls back to the top-level provider when an account has no override", () => {
    const result = resolve(
      { accounts: [{ accountId: "one" }], provider: syncProvider },
      ["one"],
      { one: "t1" },
    );

    expect(result.ok).toBe(true);
    expect(result.value?.[0].provider).toBe(syncProvider);
  });

  it("fails when a configured account has no token", () => {
    const result = resolve(
      { accounts: [{ accountId: "one" }], provider: syncProvider },
      ["one"],
      { one: undefined },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no token/);
  });

  it("fails when multiple accounts are registered without accounts[] or accountId", () => {
    const result = resolve({ provider: syncProvider }, ["one", "two"], { one: "t1", two: "t2" });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Multiple accounts registered/);
  });

  it("auto-selects the only registered account", () => {
    const result = resolve({ provider: syncProvider }, ["solo"], { solo: "t1" });

    expect(result.ok).toBe(true);
    expect(result.value).toHaveLength(1);
    expect(result.value?.[0].accountId).toBe("solo");
  });

  it("uses accountId when given", () => {
    const result = resolve({ accountId: "PICKED", provider: syncProvider }, ["one", "two"], {
      picked: "t1",
      one: "t1",
      two: "t2",
    });

    expect(result.ok).toBe(true);
    expect(result.value?.[0].accountId).toBe("picked");
  });

  it("fails when no accounts are registered", () => {
    const result = resolve({ provider: syncProvider }, []);

    expect(result.ok).toBe(false);
  });
});

describe("selectAsyncProvider", () => {
  it("returns the first async provider among resolved accounts", () => {
    const selected = selectAsyncProvider([
      { accountId: "one", account: null, provider: syncProvider },
      { accountId: "two", account: null, provider: asyncProvider },
    ]);

    expect(selected).toBe(asyncProvider);
  });

  it("returns undefined when no account runs in async mode", () => {
    expect(
      selectAsyncProvider([{ accountId: "one", account: null, provider: syncProvider }]),
    ).toBeUndefined();
  });
});
