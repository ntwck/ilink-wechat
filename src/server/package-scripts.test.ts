import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(__dirname, "../..");
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
  scripts?: Record<string, string>;
  bin?: string | Record<string, string>;
};

describe("standalone entry points", () => {
  it("exposes the login and serve scripts the README documents", () => {
    expect(pkg.scripts?.login).toBe("npm run build && node dist/src/server/index.js login");
    expect(pkg.scripts?.serve).toBe("npm run build && node dist/src/server/index.js start");
  });

  it("ships an ilink-wechat bin pointing at the built CLI", () => {
    expect(pkg.bin).toEqual({ "ilink-wechat": "./dist/src/server/index.js" });
  });
});
