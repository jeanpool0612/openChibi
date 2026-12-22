import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const DESKTOP_FILENAME = "chibi-desk.desktop";

export function resolveLinuxAutostartFilePath(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const xdgConfig = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return join(xdgConfig, "autostart", DESKTOP_FILENAME);
}

export function buildLinuxAutostartDesktopEntry(execPath: string): string {
  const escaped = execPath.replace(/(["\\$`])/g, "\\$1");
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    "Name=Chibi Desk",
    "Comment=Tu compañero de escritorio con IA 100 % local",
    `Exec="${escaped}" --hidden`,
    "Icon=chibi-desk",
    "Terminal=false",
    "StartupNotify=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

export function isLinuxLaunchAtLoginEnabled(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): boolean {
  return existsSync(resolveLinuxAutostartFilePath(env, home));
}

export function setLinuxLaunchAtLoginEnabled(
  enabled: boolean,
  execPath: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): boolean {
  const filePath = resolveLinuxAutostartFilePath(env, home);
  if (!enabled) {
    if (existsSync(filePath)) {
      unlinkSync(filePath);
    }
    return false;
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, buildLinuxAutostartDesktopEntry(execPath), "utf8");
  return true;
}
