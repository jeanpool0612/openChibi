import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";

import {
  _setPortableModeContextForTesting,
  acknowledgePortableApiKeyNotice,
  buildPortableStatusSnapshot,
  configurePortableModeBeforeReady,
  isPortableMode,
  resolvePortableModeContext,
} from "../../src/app/portable-mode.js";
import { isLaunchAtLoginSupported } from "../../src/control-center/control-center-settings-ipc.js";

afterEach(() => {
  _setPortableModeContextForTesting(null);
});

test("resolvePortableModeContext detects electron-builder PORTABLE_EXECUTABLE_DIR and targets data/", () => {
  const usbDir = join(tmpdir(), "chibi-usb-drive");
  const ctx = resolvePortableModeContext({
    env: { PORTABLE_EXECUTABLE_DIR: usbDir },
    argv: ["ChibiDesk.exe"],
    execPath: join(tmpdir(), "extracted", "ChibiDesk.exe"),
    existsSync: () => false,
  });
  assert.equal(ctx.active, true);
  assert.equal(ctx.source, "electron-builder");
  assert.equal(ctx.baseDir, resolve(usbDir));
  assert.equal(ctx.dataDir, join(resolve(usbDir), "data"));
  assert.equal(ctx.shouldOverrideUserData, true);
});

test("resolvePortableModeContext supports --portable flag and portable.flag marker beside execPath", () => {
  const dir = join(tmpdir(), "chibi-folder");
  const execPath = join(dir, "ChibiDesk.exe");

  const byFlag = resolvePortableModeContext({
    env: {},
    argv: [execPath, "--portable"],
    execPath,
    existsSync: () => false,
  });
  assert.equal(byFlag.active, true);
  assert.equal(byFlag.source, "flag");
  assert.equal(byFlag.dataDir, join(resolve(dir), "data"));

  const byMarker = resolvePortableModeContext({
    env: {},
    argv: [execPath],
    execPath,
    existsSync: (p) => p === join(resolve(dir), "portable.flag"),
  });
  assert.equal(byMarker.active, true);
  assert.equal(byMarker.source, "marker");
  assert.equal(byMarker.dataDir, join(resolve(dir), "data"));
});

test("explicit --user-data-dir keeps portable guards active without overriding the userData path", () => {
  const usbDir = join(tmpdir(), "chibi-usb-override");
  const ctx = resolvePortableModeContext({
    env: { PORTABLE_EXECUTABLE_DIR: usbDir },
    argv: ["ChibiDesk.exe", "--user-data-dir=C:\\temp\\custom"],
    execPath: "C:\\app\\ChibiDesk.exe",
    existsSync: () => false,
  });
  assert.equal(ctx.active, true);
  assert.equal(ctx.shouldOverrideUserData, false);
});

test("configurePortableModeBeforeReady creates data/ next to portable exe, sets userData, and disables launch-at-login", () => {
  const root = mkdtempSync(join(tmpdir(), "chibi-portable-test-"));
  try {
    let appliedPath: string | null = null;
    const ctx = configurePortableModeBeforeReady(
      {
        setPath: (_name, path) => {
          appliedPath = path;
        },
      },
      {
        env: { PORTABLE_EXECUTABLE_DIR: root },
        argv: ["ChibiDesk.exe"],
        execPath: join(root, "temp", "ChibiDesk.exe"),
      },
    );
    assert.equal(ctx.active, true);
    assert.equal(isPortableMode(), true);
    assert.equal(appliedPath, join(resolve(root), "data"));
    assert.equal(existsSync(join(resolve(root), "data")), true);
    assert.equal(isLaunchAtLoginSupported(), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("portable API-key notice shows on first launch, hides after dismiss on same PC, and re-shows on another PC or unreadable secrets", () => {
  const root = mkdtempSync(join(tmpdir(), "chibi-portable-notice-"));
  try {
    const dataDir = join(root, "data");
    const ctx = resolvePortableModeContext({
      env: { PORTABLE_EXECUTABLE_DIR: root },
      argv: ["ChibiDesk.exe"],
      execPath: join(root, "ChibiDesk.exe"),
    });

    const first = buildPortableStatusSnapshot({
      context: ctx,
      userDataDir: dataDir,
      machineId: "pc-casa",
      hasUnreadableSecrets: false,
    });
    assert.equal(first.active, true);
    assert.equal(first.showApiKeyNotice, true);
    assert.equal(first.isNewMachine, false);

    acknowledgePortableApiKeyNotice(dataDir, "pc-casa");

    const secondSamePc = buildPortableStatusSnapshot({
      context: ctx,
      userDataDir: dataDir,
      machineId: "pc-casa",
      hasUnreadableSecrets: false,
    });
    assert.equal(secondSamePc.showApiKeyNotice, false);

    const movedToAnotherPc = buildPortableStatusSnapshot({
      context: ctx,
      userDataDir: dataDir,
      machineId: "pc-clase",
      hasUnreadableSecrets: false,
    });
    assert.equal(movedToAnotherPc.showApiKeyNotice, true);
    assert.equal(movedToAnotherPc.isNewMachine, true);

    const unreadableOnSamePc = buildPortableStatusSnapshot({
      context: ctx,
      userDataDir: dataDir,
      machineId: "pc-casa",
      hasUnreadableSecrets: true,
    });
    assert.equal(unreadableOnSamePc.showApiKeyNotice, true);
    assert.equal(unreadableOnSamePc.hasUnreadableSecrets, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
