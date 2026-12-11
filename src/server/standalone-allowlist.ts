/**
 * Standalone-mode sender allowlist.
 *
 * Upstream 3.0 authorizes on the account's saved `userId` alone: when that field
 * is missing, `!ownerId` admits every sender. Standalone mode forwards whatever
 * it admits to the operator's own REST/WS backend, so silently admitting the
 * world on a pre-3.0 account file is an access bug. The 2.4.10 fork also
 * consulted a framework allowFrom file. Restore that, and fail closed when
 * neither source names anyone.
 */

import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../storage/state-dir.js";

export type SenderAllowDecision =
  | { allowed: true }
  | { allowed: false; reason: "not-in-allowlist" | "no-owner-or-allowlist" };

/** Credentials directory, mirroring the core `resolveOAuthDir`. */
function resolveCredentialsDir(): string {
  const override = process.env.OPENCLAW_OAUTH_DIR?.trim();
  if (override) return override;
  return path.join(resolveStateDir(), "credentials");
}

function safeKey(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const safe = trimmed.replace(/[\\/:*?"<>|]/g, "_").replace(/\.\.+/g, "_");
  return safe && safe !== "_" ? safe : "default";
}

/** `<credentials>/openclaw-weixin-<accountId>-allowFrom.json`, as core writes it. */
export function resolveAllowFromPath(accountId: string): string {
  return path.join(
    resolveCredentialsDir(),
    `${safeKey("openclaw-weixin")}-${safeKey(accountId)}-allowFrom.json`,
  );
}

/** Read the framework allowFrom list for an account; empty when absent or unreadable. */
export function readStandaloneAllowFrom(accountId: string): string[] {
  try {
    const raw = fs.readFileSync(resolveAllowFromPath(accountId), "utf-8");
    const parsed = JSON.parse(raw) as { allowFrom?: unknown };
    if (!Array.isArray(parsed.allowFrom)) return [];
    return parsed.allowFrom.filter(
      (id): id is string => typeof id === "string" && id.trim() !== "",
    );
  } catch {
    return [];
  }
}

/**
 * Decide whether a sender may be forwarded.
 *
 * Precedence, matching the 2.4.10 fork:
 *   1. a non-empty allowFrom file is authoritative;
 *   2. otherwise the scanned account owner is the only allowed sender;
 *   3. neither present -> refuse everyone (the caller warns once at start).
 */
export function resolveSenderAllow(params: {
  senderId: string;
  ownerId?: string;
  allowFrom: string[];
}): SenderAllowDecision {
  const allowFrom = params.allowFrom.filter((id) => typeof id === "string" && id.trim() !== "");
  if (allowFrom.length > 0) {
    return allowFrom.includes(params.senderId)
      ? { allowed: true }
      : { allowed: false, reason: "not-in-allowlist" };
  }
  const ownerId = params.ownerId?.trim();
  if (!ownerId) return { allowed: false, reason: "no-owner-or-allowlist" };
  return params.senderId === ownerId
    ? { allowed: true }
    : { allowed: false, reason: "not-in-allowlist" };
}
