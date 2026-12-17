import { execFile } from "node:child_process";
import { mkdir, rename, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import type {
  GuardianDisabledStartupBackup,
  GuardianProcessFinding,
  GuardianProcessSignatureStatus,
  GuardianStartupEntry,
  GuardianStartupSource,
} from "./guardian-contract.js";

const execFileAsync = promisify(execFile);
const POWERSHELL_TIMEOUT_MS = 12_000;

async function runPowerShellJson(script: string): Promise<unknown> {
  if (process.platform !== "win32") return [];
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { timeout: POWERSHELL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    return JSON.parse(trimmed) as unknown;
  } catch {
    return [];
  }
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value && typeof value === "object" ? [value] : [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Inspects Windows startup entries from HKCU/HKLM Run & RunOnce registry keys,
 * Startup folders, and user logon Scheduled Tasks. Strictly read-only.
 */
export async function scanWindowsStartupItems(): Promise<readonly GuardianStartupEntry[]> {
  if (process.platform !== "win32") return [];

  const script = `
$items = @()
$regKeys = @(
  @{ Source = 'hkcu-run'; Path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; CanDisable = $true },
  @{ Source = 'hkcu-runonce'; Path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce'; CanDisable = $true },
  @{ Source = 'hklm-run'; Path = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; CanDisable = $false },
  @{ Source = 'hklm-runonce'; Path = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce'; CanDisable = $false }
)
foreach ($rk in $regKeys) {
  if (Test-Path $rk.Path) {
    try {
      $props = Get-ItemProperty -Path $rk.Path -ErrorAction Stop
      foreach ($p in $props.PSObject.Properties) {
        if ($p.Name -notlike 'PS*') {
          $items += [PSCustomObject]@{
            name = [string]$p.Name
            command = [string]$p.Value
            source = $rk.Source
            location = $rk.Path
            canDisable = $rk.CanDisable
          }
        }
      }
    } catch {}
  }
}
$userStartup = [Environment]::GetFolderPath('Startup')
if ($userStartup -and (Test-Path $userStartup)) {
  Get-ChildItem -Path $userStartup -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object {
    $items += [PSCustomObject]@{
      name = $_.BaseName
      command = $_.FullName
      source = 'startup-folder'
      location = $_.FullName
      canDisable = $true
    }
  }
}
$commonStartup = [Environment]::GetFolderPath('CommonStartup')
if ($commonStartup -and (Test-Path $commonStartup)) {
  Get-ChildItem -Path $commonStartup -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object {
    $items += [PSCustomObject]@{
      name = $_.BaseName
      command = $_.FullName
      source = 'startup-folder'
      location = $_.FullName
      canDisable = $false
    }
  }
}
try {
  Get-ScheduledTask -ErrorAction Stop | Where-Object { $_.State -ne 'Disabled' -and $_.TaskPath -notlike '\\Microsoft\\*' } | ForEach-Object {
    $hasLogon = $false
    foreach ($tr in $_.Triggers) {
      if ($tr.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' -or $tr.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger') {
        $hasLogon = $true
      }
    }
    if ($hasLogon) {
      $act = ($_.Actions | Select-Object -First 1)
      $cmd = if ($act) { "$($act.Execute) $($act.Arguments)".Trim() } else { '' }
      $items += [PSCustomObject]@{
        name = $_.TaskName
        command = $cmd
        source = 'scheduled-task'
        location = "$($_.TaskPath)$($_.TaskName)"
        canDisable = $false
      }
    }
  }
} catch {}
$items | ConvertTo-Json -Depth 3 -Compress
`;

  const raw = asArray(await runPowerShellJson(script));
  const results: GuardianStartupEntry[] = [];
  const validSources = new Set<GuardianStartupSource>([
    "hkcu-run",
    "hkcu-runonce",
    "hklm-run",
    "hklm-runonce",
    "startup-folder",
    "scheduled-task",
  ]);

  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const name = asString(record.name);
    const command = asString(record.command);
    const source = asString(record.source) as GuardianStartupSource;
    const location = asString(record.location);
    if (!name || !validSources.has(source)) continue;
    results.push({
      id: `${source}:${name.toLowerCase()}:${i}`,
      name,
      command,
      source,
      location,
      enabled: true,
      canDisable: record.canDisable === true,
    });
  }
  return results;
}

/**
 * Inspects running background processes on Windows and flags unusual ones:
 * - Executables running from %TEMP% or AppData without a valid Authenticode signature.
 * - Unsigned non-Windows processes or processes with sustained high RAM (> 1024 MB).
 * Strictly read-only: NEVER kills or terminates any process.
 */
export async function scanWindowsSuspiciousProcesses(): Promise<readonly GuardianProcessFinding[]> {
  if (process.platform !== "win32") return [];

  const script = `
$tempPath = [IO.Path]::GetTempPath().ToLowerInvariant()
$appData = [Environment]::GetFolderPath('ApplicationData').ToLowerInvariant()
$localAppData = [Environment]::GetFolderPath('LocalApplicationData').ToLowerInvariant()
$winDir = $env:WINDIR.ToLowerInvariant()
$findings = @()
$seenPaths = @{}
$procs = Get-Process -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending
foreach ($p in $procs) {
  $exe = ''
  try { $exe = $p.Path } catch { continue }
  if (-not $exe) { continue }
  $lower = $exe.ToLowerInvariant()
  if ($lower.StartsWith($winDir)) { continue }
  $memMb = [Math]::Round($p.WorkingSet64 / 1MB, 1)
  $cpuSec = 0
  try { if ($p.CPU) { $cpuSec = [Math]::Round([double]$p.CPU, 1) } } catch {}
  $inTemp = $lower.StartsWith($tempPath) -or $lower.Contains('\\temp\\')
  $inAppData = ($appData -and $lower.StartsWith($appData)) -or ($localAppData -and $lower.StartsWith($localAppData))
  $highMem = $memMb -ge 1024
  if (-not ($inTemp -or $inAppData -or $highMem)) { continue }
  if ($seenPaths.ContainsKey($lower)) { continue }
  $seenPaths[$lower] = $true
  $sigStatus = 'unknown'
  $publisher = ''
  try {
    $sig = Get-AuthenticodeSignature -FilePath $exe -ErrorAction Stop
    if ($sig.Status -eq 'Valid') {
      $sigStatus = 'signed'
      if ($sig.SignerCertificate) { $publisher = [string]$sig.SignerCertificate.Subject }
    } else {
      $sigStatus = 'unsigned'
    }
  } catch { $sigStatus = 'unknown' }
  $reasons = @()
  if ($inTemp) { $reasons += 'Se ejecuta desde carpeta temporal (%TEMP%)' }
  if ($sigStatus -eq 'unsigned') { $reasons += 'Sin firma digital válida' }
  if ($inAppData -and $sigStatus -ne 'signed') { $reasons += 'Ejecutable sin firma en AppData' }
  if ($highMem) { $reasons += "Consumo alto de memoria ($memMb MB)" }
  if ($reasons.Count -gt 0) {
    $findings += [PSCustomObject]@{
      pid = $p.Id
      name = $p.ProcessName
      executablePath = $exe
      memoryMb = $memMb
      cpuSeconds = $cpuSec
      signed = $sigStatus
      publisher = $publisher
      reasons = $reasons
    }
  }
  if ($findings.Count -ge 25) { break }
}
$findings | ConvertTo-Json -Depth 4 -Compress
`;

  const raw = asArray(await runPowerShellJson(script));
  const results: GuardianProcessFinding[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const name = asString(record.name);
    const executablePath = asString(record.executablePath);
    if (!name || !executablePath) continue;
    const signedRaw = asString(record.signed);
    const signed: GuardianProcessSignatureStatus =
      signedRaw === "signed" || signedRaw === "unsigned" ? signedRaw : "unknown";
    const publisher = extractCommonName(asString(record.publisher));
    const reasons = Array.isArray(record.reasons)
      ? record.reasons.filter((reason): reason is string => typeof reason === "string" && reason.trim().length > 0)
      : [];
    if (reasons.length === 0) continue;
    results.push({
      pid: Math.trunc(asNumber(record.pid)),
      name,
      executablePath,
      memoryMb: asNumber(record.memoryMb),
      cpuSeconds: asNumber(record.cpuSeconds),
      signed,
      ...(publisher ? { publisher } : {}),
      reasons,
    });
  }
  return results;
}

function extractCommonName(subject: string): string | undefined {
  if (!subject) return undefined;
  const match = /CN=([^,]+)/i.exec(subject);
  return match?.[1]?.trim() || subject.slice(0, 80);
}

function registryPathForSource(source: GuardianStartupSource): string | null {
  if (source === "hkcu-run") return "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
  if (source === "hkcu-runonce") return "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce";
  return null;
}

/**
 * Reversibly disables a user-level Windows startup entry and returns a backup
 * descriptor so the user can re-enable it with one click from History/Settings.
 */
export async function disableWindowsStartupEntry(
  entry: GuardianStartupEntry,
  backupDir: string,
): Promise<GuardianDisabledStartupBackup> {
  if (process.platform !== "win32") {
    throw new Error("Desactivar elementos de inicio solo está disponible en Windows.");
  }
  if (!entry.canDisable) {
    throw new Error("Este elemento es de sistema o requiere permisos de administrador; solo se muestra como informativo.");
  }

  const id = `startup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const regPath = registryPathForSource(entry.source);
  if (regPath) {
    await execFileAsync("reg.exe", ["delete", regPath, "/v", entry.name, "/f"], {
      timeout: 8000,
      windowsHide: true,
    });
    return {
      id,
      name: entry.name,
      source: entry.source,
      location: regPath,
      command: entry.command,
      disabledAt: Date.now(),
    };
  }

  if (entry.source === "startup-folder") {
    await stat(entry.location);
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

  throw new Error("Tipo de elemento de inicio no compatible con desactivación reversible.");
}

/** Re-enables a previously disabled user-level startup entry. */
export async function restoreWindowsStartupEntry(backup: GuardianDisabledStartupBackup): Promise<void> {
  if (process.platform !== "win32") {
    throw new Error("Restaurar elementos de inicio solo está disponible en Windows.");
  }
  const regPath = registryPathForSource(backup.source);
  if (regPath) {
    await execFileAsync(
      "reg.exe",
      ["add", regPath, "/v", backup.name, "/t", "REG_SZ", "/d", backup.command, "/f"],
      { timeout: 8000, windowsHide: true },
    );
    return;
  }
  if (backup.source === "startup-folder") {
    await mkdir(dirname(backup.location), { recursive: true });
    await rename(backup.command, backup.location);
    return;
  }
  throw new Error("No se puede restaurar este tipo de elemento de inicio.");
}
