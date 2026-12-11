import { describe, expect, it } from "vitest";

import { resolveSenderAllow } from "./standalone-allowlist.js";

describe("resolveSenderAllow", () => {
  it("allows a sender listed in a non-empty allowFrom file", () => {
    expect(
      resolveSenderAllow({ senderId: "u1", ownerId: "owner", allowFrom: ["u1", "u2"] }),
    ).toEqual({ allowed: true });
  });

  it("treats the allowFrom file as authoritative over the owner", () => {
    // Owner is not in the list, so they are refused: the file wins.
    expect(
      resolveSenderAllow({ senderId: "owner", ownerId: "owner", allowFrom: ["u1"] }),
    ).toEqual({ allowed: false, reason: "not-in-allowlist" });
  });

  it("falls back to the scanned owner when the file is empty", () => {
    expect(resolveSenderAllow({ senderId: "owner", ownerId: "owner", allowFrom: [] })).toEqual({
      allowed: true,
    });
    expect(resolveSenderAllow({ senderId: "stranger", ownerId: "owner", allowFrom: [] })).toEqual({
      allowed: false,
      reason: "not-in-allowlist",
    });
  });

  it("fails closed when there is neither an owner nor an allowFrom list", () => {
    expect(resolveSenderAllow({ senderId: "anyone", ownerId: undefined, allowFrom: [] })).toEqual({
      allowed: false,
      reason: "no-owner-or-allowlist",
    });
    expect(resolveSenderAllow({ senderId: "anyone", ownerId: "  ", allowFrom: [] })).toEqual({
      allowed: false,
      reason: "no-owner-or-allowlist",
    });
  });
});
