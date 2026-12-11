import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { allowedMediaRoots, resolveAllowedLocalMediaPath } from "./media-path-guard.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "media-guard-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("resolveAllowedLocalMediaPath", () => {
  it("accepts a plain path inside the temp root", () => {
    const file = path.join(scratch, "ok.png");
    fs.writeFileSync(file, "x");
    expect(resolveAllowedLocalMediaPath(file)).toEqual({ path: fs.realpathSync(file) });
  });

  it("accepts a file:// URL inside the temp root", () => {
    const file = path.join(scratch, "ok2.png");
    fs.writeFileSync(file, "x");
    expect(resolveAllowedLocalMediaPath(`file://${file}`)).toEqual({
      path: fs.realpathSync(file),
    });
  });

  it("rejects an absolute path outside every allowed root", () => {
    const result = resolveAllowedLocalMediaPath("/etc/passwd");
    expect("rejected" in result).toBe(true);
  });

  it("rejects a file:// URL pointing at the account credentials", () => {
    const result = resolveAllowedLocalMediaPath("file:///root/.openclaw/openclaw-weixin/accounts/x.json");
    expect("rejected" in result).toBe(true);
  });

  it("rejects a symlink that resolves outside the root", () => {
    const link = path.join(scratch, "escape.png");
    fs.symlinkSync("/etc/passwd", link);
    const result = resolveAllowedLocalMediaPath(link);
    expect("rejected" in result).toBe(true);
  });

  it("rejects a remote URL (that path is the downloader's job)", () => {
    expect(resolveAllowedLocalMediaPath("https://example.com/a.png")).toEqual({
      rejected: "not a local path",
    });
  });

  it("allows the state media root", () => {
    const root = allowedMediaRoots().find((r) => r.includes("media"))!;
    expect(resolveAllowedLocalMediaPath(path.join(root, "x.png"))).toEqual({
      path: path.join(root, "x.png"),
    });
  });
});
