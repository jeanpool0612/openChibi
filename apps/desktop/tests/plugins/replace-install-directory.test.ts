import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { replaceInstallDirectory } from "../../src/plugins/plugin-service-helpers.js";

describe("replaceInstallDirectory Windows resilience", () => {
  it("replaces an existing plugin directory cleanly and removes the backup", async () => {
    const root = mkdtempSync(join(tmpdir(), "chibi-replace-dir-"));
    try {
      const installPath = join(root, "openpets.simple-timer");
      const tempPath = join(root, ".tmp-bundled-openpets.simple-timer");
      mkdirSync(installPath, { recursive: true });
      mkdirSync(tempPath, { recursive: true });
      writeFileSync(join(installPath, "version.txt"), "3.0.0", "utf8");
      writeFileSync(join(tempPath, "version.txt"), "3.0.1", "utf8");

      await replaceInstallDirectory(root, installPath, tempPath);

      assert.equal(readFileSync(join(installPath, "version.txt"), "utf8"), "3.0.1");
      assert.equal(existsSync(tempPath), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
