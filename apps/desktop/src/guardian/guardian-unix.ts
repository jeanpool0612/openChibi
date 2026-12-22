import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rename, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import type {
  GuardianDisabledStartupBackup,
  GuardianProcessFinding,
  GuardianStartupEntry,
} from "./guardian-contract.js";

const execFileAsync = promisify(execFile);
const PS_TIMEOUT_MS = 8_000;

export function parseDesktopAutostartEntry(
  content: string,
  filePath: string,
  canDisable: boolean,
  index: number,
): GuardianStartupEntry | null {
  let inDesktopEntry = false;
  let name = "";
  let execCmd = "";
  let hidden = false;
  let gnomeDisabled = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      inDesktopEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!inDesktopEntry) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key === "Name" && !name) name = value;
    else if (key === "Exec" && !execCmd) execCmd = value;
    else if (key === "Hidden" && value.toLowerCase() === "true") hidden = true;
    else if (key === "X-GNOME-Autostart-enabled" && value.toLowerCase() === "false") gnomeDisabled = true;
  }

  if (hidden || gnomeDisabled) return null;
  const fallbackName = basename(filePath, ".desktop");
  const resolvedName = name || fallbackName;
  if (!resolvedName) return null;

  return {
    id: `linux-autostart:${resolvedName.toLowerCase()}:${index}`,
    name: resolvedName,
    command: execCmd || filePath,
    source: "linux-autostart",
    location: filePath,
    enabled: true,
    canDisable,
  };
}

export function parseMacOsLaunchAgentPlist(
  content: string,
  filePath: string,
  canDisable: boolean,
  index: number,
): GuardianStartupEntry | null {
  if (/<key>\s*Disabled\s*<\/key>\s*<true\s*\/>/i.test(content)) {
    return null;
  }
  const labelMatch = /<key>\s*Label\s*<\/key>\s*<string>([^<]+)<\/string>/i.exec(content);
  const progMatch = /<key>\s*Program\s*<\/key>\s*<string>([^<]+)<\/string>/i.exec(content);
  const argsMatch = /<key>\s*ProgramArguments\s*<\/key>\s*<array>([\s\S]*?)<\/array>/i.exec(content);

  let command = progMatch?.[1]?.trim() ?? "";
  if (!command && argsMatch?.[1]) {
    const argParts = [...argsMatch[1].matchAll(/<string>([^<]+)<\/string>/gi)]
      .map((match) => match[1]?.trim() ?? "")
      .filter(Boolean);
    command = argParts.join(" ");
  }

  const resolvedName = labelMatch?.[1]?.trim() || basename(filePath, ".plist");
  if (!resolvedName) return null;

  return {
    id: `macos-launch-agent:${resolvedName.toLowerCase()}:${index}`,
    name: resolvedName,
    command: command || filePath,
    source: "macos-launch-agent",
    location: filePath,
    enabled: true,
    canDisable,
  };
}

async function scanDirectoryFiles(
  dirPath: string,
  extension: string,
): Promise<readonly { readonly path: string; readonly content: string }[]> {
  try {
    const names = await readdir(dirPath);
    const out: { readonly path: string; readonly content: string }[] = [];
    for (const name of names) {
      if (!name.toLowerCase().endsWith(extension)) continue;
      const fullPath = join(dirPath, name);
      try {
        const info = await stat(fullPath);
        if (!info.isFile()) continue;
        const content = await readFile(fullPath, "utf8");
        out.push({ path: fullPath, content });
      } catch {
        continue;
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Inspects startup entries on Linux (~/.config/autostart, /etc/xdg/autostart)
 * and macOS (~/Library/LaunchAgents, /Library/LaunchAgents). Strictly read-only.
 */
export async function scanUnixStartupItems(
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): Promise<readonly GuardianStartupEntry[]> {
  const results: GuardianStartupEntry[] = [];
  let idx = 0;

  if (platform === "linux") {
    const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
    const dirs: readonly { readonly dir: string; readonly canDisable: boolean }[] = [
      { dir: join(xdgConfigHome, "autostart"), canDisable: true },
      { dir: "/etc/xdg/autostart", canDisable: false },
    ];
    for (const target of dirs) {
      const files = await scanDirectoryFiles(target.dir, ".desktop");
      for (const file of files) {
        const parsed = parseDesktopAutostartEntry(file.content, file.path, target.canDisable, idx++);
        if (parsed) results.push(parsed);
      }
    }
    return results;
  }

  if (platform === "darwin") {
    const dirs: readonly { readonly dir: string; readonly canDisable: boolean }[] = [
      { dir: join(home, "Library", "LaunchAgents"), canDisable: true },
      { dir: "/Library/LaunchAgents", canDisable: false },
    ];
    for (const target of dirs) {
      const files = await scanDirectoryFiles(target.dir, ".plist");
      for (const file of files) {
        const parsed = parseMacOsLaunchAgentPlist(file.content, file.path, target.canDisable, idx++);
        if (parsed) results.push(parsed);
      }
    }
    return results;
  }

  return [];
}

/**
 * Pure parser for `ps -eo pid=,rss=,comm=,args=` output. Flags processes running
 * from temporary directories (/tmp, /var/tmp, /dev/shm) or consuming >= 1024 MB RAM.
 * Strictly read-only: NEVER kills or terminates any process.
 */
export function parseUnixPsOutput(stdout: string, ownPid = process.pid): readonly GuardianProcessFinding[] {
  const findings: GuardianProcessFinding[] = [];
  const seen = new Set<string>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
    if (!match) continue;

    const pid = Number(match[1]);
    const rssKb = Number(match[2]);
    const comm = match[3] ?? "";
    const args = (match[4] ?? "").trim() || comm;
    if (!Number.isFinite(pid) || pid <= 1 || pid === ownPid) continue;
    if (comm.startsWith("[") && comm.endsWith("]")) continue; // kernel thread

    const memoryMb = Math.round((rssKb / 1024) * 10) / 10;
    const firstToken = args.split(/\s+/)[0] ?? comm;
    const lowerCmd = firstToken.toLowerCase();
    const inTemp =
      lowerCmd.startsWith("/tmp/")
      || lowerCmd.startsWith("/var/tmp/")
      || lowerCmd.startsWith("/dev/shm/")
      || lowerCmd.startsWith("/private/tmp/");
    const highMem = memoryMb >= 1024;
    if (!inTemp && !highMem) continue;

    const dedupeKey = `${comm}:${firstToken}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const reasons: string[] = [];
    if (inTemp) reasons.push("Se ejecuta desde carpeta temporal (/tmp)");
    if (highMem) reasons.push(`Consumo alto de memoria (${memoryMb} MB)`);

    findings.push({
      pid,
      name: comm,
      executablePath: firstToken,
      memoryMb,
      cpuSeconds: 0,
      signed: "unknown",
      reasons,
    });
    if (findings.length >= 25) break;
  }

  return findings.sort((a, b) => b.memoryMb - a.memoryMb);
}

export async function scanUnixSuspiciousProcesses(): Promise<readonly GuardianProcessFinding[]> {
  if (process.platform !== "linux" && process.platform !== "darwin") return [];
  try {
    const { stdout } = await execFileAsync("ps", ["-eo", "pid=,rss=,comm=,args="], {
      timeout: PS_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    return parseUnixPsOutput(stdout);
  } catch {
    return [];
  }
}

export async function disableUnixStartupEntry(
  entry: GuardianStartupEntry,
  backupDir: string,
): Promise<GuardianDisabledStartupBackup> {
  if (!entry.canDisable) {
    throw new Error("Este elemento es de sistema o requiere permisos de administrador; solo se muestra como informativo.");
  }
  if (entry.source !== "linux-autostart" && entry.source !== "macos-launch-agent") {
    throw new Error("Tipo de elemento de inicio no compatible con desactivación reversible.");
  }
  await stat(entry.location);
  const id = `startup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const startupBackupDir = join(backupDir, "disabled-startup");
  await mkdir(startupBackupDir, { recursive: true });
  const destination = join(startupBackupDir, `${id}__${basename(entry.location)}`);
  await rename(entry.location, destination);
  return {
    id,
    name: entry.name,
    source: entry.source,
    location: entry.location,
    command: destination,
    disabledAt: Date.now(),
  };
}

export async function restoreUnixStartupEntry(backup: GuardianDisabledStartupBackup): Promise<void> {
  if (backup.source !== "linux-autostart" && backup.source !== "macos-launch-agent") {
    throw new Error("No se puede restaurar este tipo de elemento de inicio.");
  }
  await mkdir(dirname(backup.location), { recursive: true });
  await rename(backup.command, backup.location);
}
