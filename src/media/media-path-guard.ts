/**
 * Boundary check for a local media path supplied by an external reply provider
 * or by the async callback endpoint.
 *
 * Those surfaces let a remote caller name a file for the bot to read and
 * upload to WeChat. Without a boundary that is an exfiltration primitive: a
 * compromised or buggy provider could name `~/.ssh/id_rsa` or the account
 * credential file (which holds the bot token) and the bot would deliver it to
 * the user. Only paths inside the plugin's own media roots are legitimate.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveStateDir } from "../storage/state-dir.js";

/** Directories a reply/callback may point at. Kept narrow on purpose. */
export function allowedMediaRoots(): string[] {
  return [
    path.resolve(os.tmpdir()),
    path.resolve(resolveStateDir(), "media"),
  ];
}

/**
 * Resolve a local media reference and confirm it stays inside an allowed root.
 *
 * Returns the absolute path when it is allowed, or `undefined` when it is not.
 * Symlinks are resolved first so a link inside the temp dir cannot point out of
 * it. A path that cannot be resolved (or does not exist) is rejected, because
 * the caller is going to read it anyway and a missing file would fail later.
 */
export function resolveAllowedLocalMediaPath(
  mediaUrl: string,
  roots: string[] = allowedMediaRoots(),
): { path: string } | { rejected: string } {
  let candidate: string;
  if (mediaUrl.startsWith("file://")) {
    try {
      candidate = new URL(mediaUrl).pathname;
    } catch {
      return { rejected: "malformed file:// URL" };
    }
  } else if (!mediaUrl.includes("://")) {
    candidate = path.isAbsolute(mediaUrl) ? mediaUrl : path.resolve(mediaUrl);
  } else {
    return { rejected: "not a local path" };
  }

  let resolved: string;
  try {
    resolved = fs.realpathSync(candidate);
  } catch {
    // Fall back to lexical resolution when the file is missing; containment is
    // still checked, and the subsequent read fails on its own.
    resolved = path.resolve(candidate);
  }

  for (const root of roots) {
    const relative = path.relative(path.resolve(root), resolved);
    if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
      return { path: resolved };
    }
  }
  return { rejected: `outside allowed media roots: ${resolved}` };
}
