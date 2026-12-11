/**
 * Standalone media sink — replaces the gateway's `channelRuntime.media.saveMediaBuffer`.
 *
 * Returns the same `SavedMedia` shape (`id`, `path`, `size`, `contentType`) so the
 * upstream inbound pipeline can consume it unchanged.  Files land under
 * `<os.tmpdir()>/ilink-wechat/media/<subdir>` because there is no OpenClaw media
 * store to own them in standalone mode.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { logger } from "../util/logger.js";

export type SavedMedia = {
  id: string;
  path: string;
  size: number;
  contentType?: string;
};

function extensionFor(contentType: string | undefined, originalFilename: string | undefined): string {
  if (originalFilename) {
    const dot = originalFilename.lastIndexOf(".");
    if (dot >= 0 && dot < originalFilename.length - 1) {
      return originalFilename.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, "") || "bin";
    }
  }
  if (contentType) {
    const bare = contentType.split(";")[0].trim();
    const slash = bare.indexOf("/");
    const sub = slash >= 0 ? bare.slice(slash + 1) : bare;
    const cleaned = sub.split("+")[0].replace(/[^a-zA-Z0-9]/g, "");
    if (cleaned) return cleaned;
  }
  return "bin";
}

export async function standaloneMediaSave(
  buffer: Buffer,
  contentType?: string,
  subdir?: string,
  maxBytes?: number,
  originalFilename?: string,
): Promise<SavedMedia> {
  if (maxBytes != null && buffer.length > maxBytes) {
    throw new Error(
      `standaloneMediaSave: media too large (${buffer.length} > ${maxBytes} bytes)`,
    );
  }

  const safeSubdir = (subdir ?? "inbound")
    .split(/[\\/]+/)
    .filter((part) => part && part !== "." && part !== "..")
    .join(path.sep);
  const dir = path.join(os.tmpdir(), "ilink-wechat", "media", safeSubdir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const id = randomBytes(16).toString("hex");
  const ext = extensionFor(contentType, originalFilename);
  const filePath = path.join(dir, `${id}.${ext}`);
  // Decrypted media is private: owner-only, matching the gateway quote-store sink.
  await fs.promises.writeFile(filePath, buffer, { mode: 0o600 });

  logger.debug(`standaloneMediaSave: saved ${buffer.length}B to ${filePath}`);
  return {
    id,
    path: filePath,
    size: buffer.length,
    ...(contentType ? { contentType } : {}),
  };
}
