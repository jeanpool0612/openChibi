import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { isWaylandSession } from "../../src/clipboard/clipboard-history-service.js";
import { getForbiddenPathReason } from "../../src/guardian/guardian-safety.js";
import {
  parseDesktopAutostartEntry,
  parseMacOsLaunchAgentPlist,
  parseUnixPsOutput,
} from "../../src/guardian/guardian-unix.js";
import {
  buildLinuxAutostartDesktopEntry,
  isLinuxLaunchAtLoginEnabled,
  setLinuxLaunchAtLoginEnabled,
} from "../../src/platform/linux-autostart.js";

describe("Linux & macOS platform support (Fase 5)", () => {
  it("manages ~/.config/autostart/chibi-desk.desktop cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "chibi-linux-autostart-"));
    try {
      const env = { XDG_CONFIG_HOME: dir };
      assert.equal(isLinuxLaunchAtLoginEnabled(env, dir), false);
      assert.equal(setLinuxLaunchAtLoginEnabled(true, "/opt/Chibi Desk/ChibiDesk", env, dir), true);
      assert.equal(isLinuxLaunchAtLoginEnabled(env, dir), true);
      const desktop = readFileSync(join(dir, "autostart", "chibi-desk.desktop"), "utf8");
      assert.ok(desktop.includes('Exec="/opt/Chibi Desk/ChibiDesk" --hidden'));
      assert.ok(desktop.includes("X-GNOME-Autostart-enabled=true"));
      assert.equal(setLinuxLaunchAtLoginEnabled(false, "/opt/Chibi Desk/ChibiDesk", env, dir), false);
      assert.equal(isLinuxLaunchAtLoginEnabled(env, dir), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("escapes executable paths in Linux autostart desktop entries", () => {
    const content = buildLinuxAutostartDesktopEntry('/usr/bin/Chibi "Desk"');
    assert.ok(content.includes('Exec="/usr/bin/Chibi \\"Desk\\"" --hidden'));
  });

  it("parses Linux .desktop autostart and macOS .plist LaunchAgent files", () => {
    const visible = parseDesktopAutostartEntry(
      "[Desktop Entry]\nName=Dropbox\nExec=dropbox start -i\nX-GNOME-Autostart-enabled=true\n",
      "/home/user/.config/autostart/dropbox.desktop",
      true,
      0,
    );
    assert.ok(visible);
    assert.equal(visible.name, "Dropbox");
    assert.equal(visible.command, "dropbox start -i");
    assert.equal(visible.source, "linux-autostart");
    assert.equal(visible.canDisable, true);

    const hidden = parseDesktopAutostartEntry(
      "[Desktop Entry]\nName=DisabledApp\nExec=foo\nHidden=true\n",
      "/home/user/.config/autostart/disabled.desktop",
      true,
      1,
    );
    assert.equal(hidden, null);

    const plist = parseMacOsLaunchAgentPlist(
      `<plist><dict><key>Label</key><string>com.example.sync</string><key>ProgramArguments</key><array><string>/usr/local/bin/syncd</string><string>--quiet</string></array></dict></plist>`,
      "/Users/ana/Library/LaunchAgents/com.example.sync.plist",
      true,
      0,
    );
    assert.ok(plist);
    assert.equal(plist.name, "com.example.sync");
    assert.equal(plist.command, "/usr/local/bin/syncd --quiet");
    assert.equal(plist.source, "macos-launch-agent");
  });

  it("flags temp-folder and high-RAM processes from Unix ps output", () => {
    const sample = [
      "   1   4096 systemd /sbin/init",
      " 412  24576 dropper /tmp/dropper --stealth",
      " 888 1536000 heavy-app /usr/bin/heavy-app --gpu",
      " 999  12000 [kworker/u8:1] [kworker/u8:1]",
      "1234  50000 normal-app /usr/bin/normal-app",
    ].join("\n");

    const findings = parseUnixPsOutput(sample, 99999);
    assert.equal(findings.length, 2);
    assert.equal(findings[0]?.name, "heavy-app");
    assert.equal(findings[0]?.memoryMb, 1500);
    assert.equal(findings[1]?.name, "dropper");
    assert.ok(findings[1]?.reasons.some((r) => r.includes("/tmp")));
  });

  it("blocks Linux and macOS system and dot-config directories in PC Guardian", () => {
    assert.ok(getForbiddenPathReason("/etc/passwd"));
    assert.ok(getForbiddenPathReason("/usr/bin/bash"));
    assert.ok(getForbiddenPathReason("/home/user/.config/chibi"));
    assert.ok(getForbiddenPathReason("/home/user/.ssh/id_ed25519"));
  });

  it("disables wl-paste Wayland fallback when Electron runs on X11 / WSLg", () => {
    assert.equal(
      isWaylandSession("linux", { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }, ["--ozone-platform=x11"]),
      false,
    );
    assert.equal(
      isWaylandSession("linux", { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }, []),
      false,
    );
    assert.equal(
      isWaylandSession("linux", { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" }, []),
      true,
    );
  });
});
