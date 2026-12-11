import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { standaloneMediaSave } from "./standalone-media-save.js";

const canCheckPosixModes = process.platform !== "win32";

describe("standaloneMediaSave permissions", () => {
  it("writes the media file owner-readable only", async () => {
    const saved = await standaloneMediaSave(Buffer.from("hello"), "image/jpeg", "inbound");
    try {
      expect((await fs.promises.stat(saved.path)).mode & 0o777).toBe(0o600);
    } finally {
      await fs.promises.rm(saved.path, { force: true });
    }
  });

  it("creates the leaf media directory owner-only on first write", async () => {
    // A unique subdir per run so mkdir actually creates the leaf directory.
    const subdir = `perm-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const saved = await standaloneMediaSave(Buffer.from("x"), "text/plain", subdir);
    const leaf = path.dirname(saved.path);
    try {
      expect(leaf.startsWith(os.tmpdir())).toBe(true);
      if (canCheckPosixModes) {
        expect((await fs.promises.stat(leaf)).mode & 0o777).toBe(0o700);
      }
    } finally {
      await fs.promises.rm(leaf, { recursive: true, force: true });
    }
  });
});
