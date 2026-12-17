import assert from "node:assert/strict";

import {
  isHiddenLaunchArgv,
  shouldOpenControlCenterOnStartup,
} from "../../src/app/startup-window-policy.js";

// Normal launches (Start Menu, desktop shortcut, installer runAfterFinish) open Control Center.
assert.equal(isHiddenLaunchArgv(["ChibiDesk.exe"]), false);
assert.equal(shouldOpenControlCenterOnStartup(["ChibiDesk.exe"]), true);
assert.equal(shouldOpenControlCenterOnStartup(["ChibiDesk.exe", "--updated"]), true);

// Explicit hidden/autostart flags stay in tray.
assert.equal(isHiddenLaunchArgv(["ChibiDesk.exe", "--hidden"]), true);
assert.equal(isHiddenLaunchArgv(["ChibiDesk.exe", "--HIDDEN"]), true);
assert.equal(isHiddenLaunchArgv(["ChibiDesk.exe", "--autostart"]), true);
assert.equal(isHiddenLaunchArgv(["ChibiDesk.exe", "--minimized"]), true);
assert.equal(shouldOpenControlCenterOnStartup(["ChibiDesk.exe", "--hidden"]), false);

// OS login autostart stays in tray.
assert.equal(shouldOpenControlCenterOnStartup(["ChibiDesk.exe"], { wasOpenedAtLogin: true }), false);
assert.equal(shouldOpenControlCenterOnStartup(["ChibiDesk.exe"], { wasOpenedAsHidden: true }), false);

// Explicit startup deep links keep their target route instead of overriding with dashboard.
assert.equal(shouldOpenControlCenterOnStartup(["ChibiDesk.exe"], {}, true), false);

console.error("Startup window policy validation passed.");
