import { constants } from "node:fs";
import { access, mkdir, stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { PetAssistantTextModel } from "../assistant/pet-assistant-types.js";
import type {
  GuardianActionMode,
  GuardianExplainRequest,
  GuardianExplainResult,
  GuardianHistoryEntry,
  GuardianQuarantineStorageKind,
  GuardianScanReport,
  GuardianScheduleFrequency,
  GuardianSettings,
  GuardianSettingsPatch,
  GuardianSnapshot,
} from "./guardian-contract.js";
import {
  moveFileToQuarantine,
  permanentlyDeleteQuarantinedFile,
  resolveQuarantineTarget,
  restoreQuarantinedFile,
  trashQuarantinedFile,
} from "./guardian-quarantine.js";
import {
  getForbiddenPathReason,
  normalizeComparablePath,
  validateOptionalSmbPath,
  type PathSafetyContext,
} from "./guardian-safety.js";
import { scanUserFiles } from "./guardian-scanner.js";
import { applyGuardianSettingsPatch, GuardianStore } from "./guardian-store.js";
import {
  disableUnixStartupEntry,
  restoreUnixStartupEntry,
  scanUnixStartupItems,
  scanUnixSuspiciousProcesses,
} from "./guardian-unix.js";
import {
  disableWindowsStartupEntry,
  restoreWindowsStartupEntry,
  scanWindowsStartupItems,
  scanWindowsSuspiciousProcesses,
} from "./guardian-windows.js";

const SCHEDULE_INTERVAL_MS: Readonly<Record<GuardianScheduleFrequency, number | null>> = {
  off: null,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
  monthly: 30 * 24 * 60 * 60 * 1000,
};

const SCHEDULER_POLL_MS = 15 * 60 * 1000;

export type GuardianFolderPaths = {
  readonly downloads: string;
  readonly desktop: string;
  readonly documents: string;
  readonly pictures: string;
  readonly videos: string;
  readonly appDataPaths: readonly string[];
};

export type PcGuardianServiceDependencies = {
  readonly userDataPath: string;
  readonly folderPaths?: GuardianFolderPaths;
  readonly trashItem: (filePath: string) => Promise<void>;
  readonly getTextModel?: () => PetAssistantTextModel | null;
  readonly onNotifyPet?: (message: string, kind: "warning" | "done") => void;
  readonly onSnapshotChanged?: (snapshot: GuardianSnapshot) => void;
  readonly scanStartupItems?: typeof scanWindowsStartupItems;
  readonly scanProcesses?: typeof scanWindowsSuspiciousProcesses;
  readonly now?: () => number;
};

function defaultFolderPaths(userDataPath: string): GuardianFolderPaths {
  const home = homedir();
  const posixAppData = process.platform === "win32"
    ? []
    : [
        join(home, ".config"),
        join(home, ".local", "share"),
        join(home, ".cache"),
      ];
  return {
    downloads: join(home, "Downloads"),
    desktop: join(home, "Desktop"),
    documents: join(home, "Documents"),
    pictures: join(home, "Pictures"),
    videos: join(home, "Videos"),
    appDataPaths: [
      userDataPath,
      process.env.APPDATA ?? "",
      process.env.LOCALAPPDATA ?? "",
      ...posixAppData,
    ].filter(Boolean),
  };
}

function formatBytesShort(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function pruneFilesFromReport(
  report: GuardianScanReport,
  removedNormalizedPaths: ReadonlySet<string>,
): GuardianScanReport {
  if (removedNormalizedPaths.size === 0) return report;
  const keepFile = (filePath: string): boolean =>
    !removedNormalizedPaths.has(normalizeComparablePath(filePath));

  const unusedFiles = report.unusedFiles.filter((file) => keepFile(file.path));
  const largeFiles = report.largeFiles.filter((file) => keepFile(file.path));
  const duplicates = report.duplicates
    .map((group) => {
      const remaining = group.files.filter((file) => keepFile(file.path));
      if (remaining.length < 2) return null;
      const suggestedStillPresent = remaining.some((file) => file.path === group.suggestedKeepPath);
      return {
        ...group,
        files: remaining,
        recoverableBytes: group.sizeBytes * (remaining.length - 1),
        suggestedKeepPath: suggestedStillPresent ? group.suggestedKeepPath : remaining[0]!.path,
      };
    })
    .filter((group): group is NonNullable<typeof group> => group !== null);

  return {
    ...report,
    duplicates,
    unusedFiles,
    largeFiles,
    summary: {
      ...report.summary,
      duplicateGroups: duplicates.length,
      duplicateRecoverableBytes: duplicates.reduce((sum, group) => sum + group.recoverableBytes, 0),
      unusedCount: unusedFiles.length,
      unusedTotalBytes: unusedFiles.reduce((sum, file) => sum + file.sizeBytes, 0),
      largeCount: largeFiles.length,
      largeTotalBytes: largeFiles.reduce((sum, file) => sum + file.sizeBytes, 0),
    },
  };
}

export class PcGuardianService {
  readonly #store: GuardianStore;
  readonly #localQuarantineDir: string;
  readonly #folderPaths: GuardianFolderPaths;
  readonly #deps: PcGuardianServiceDependencies;
  readonly #now: () => number;
  #scanning = false;
  #activeScanAbort: AbortController | null = null;
  #activeQuarantineAbort: AbortController | null = null;
  #activeQuarantineTarget: string;
  #activeQuarantineKind: GuardianQuarantineStorageKind = "local";
  #lastAutoNotice: string | null = null;
  #schedulerTimer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: PcGuardianServiceDependencies) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#store = new GuardianStore(deps.userDataPath);
    this.#localQuarantineDir = join(deps.userDataPath, "pc-guardian-quarantine");
    this.#folderPaths = deps.folderPaths ?? defaultFolderPaths(deps.userDataPath);
    this.#activeQuarantineTarget = this.#localQuarantineDir;
  }

  startScheduler(): void {
    if (this.#schedulerTimer) return;
    this.#schedulerTimer = setInterval(() => {
      void this.#checkScheduledScan();
    }, SCHEDULER_POLL_MS);
    this.#schedulerTimer.unref?.();
  }

  stop(): void {
    if (this.#schedulerTimer) {
      clearInterval(this.#schedulerTimer);
      this.#schedulerTimer = null;
    }
    this.#activeScanAbort?.abort();
    this.#activeScanAbort = null;
    this.#activeQuarantineAbort?.abort();
    this.#activeQuarantineAbort = null;
  }

  async getSnapshot(): Promise<GuardianSnapshot> {
    const state = this.#store.getState();
    const resolved = await resolveQuarantineTarget(
      this.#localQuarantineDir,
      state.settings.smbQuarantinePath,
    );
    this.#activeQuarantineTarget = resolved.dir;
    this.#activeQuarantineKind = resolved.kind;
    return this.#buildSnapshot();
  }

  updateSettings(patch: GuardianSettingsPatch): GuardianSnapshot {
    const previous = this.#store.getState().settings;
    const next = applyGuardianSettingsPatch(previous, patch);
    this.#store.update((current) => ({ ...current, settings: next }));
    if (previous.trialMode && !next.trialMode) {
      this.#recordHistory({
        action: "trial-mode-exit",
        mode: "manual",
        targetPath: "Guardián del PC",
        detail: "Modo prueba desactivado: acciones habilitadas según las políticas configuradas.",
        status: "ok",
      });
    }
    const snapshot = this.#buildSnapshot();
    this.#deps.onSnapshotChanged?.(snapshot);
    return snapshot;
  }

  cancelScan(): boolean {
    if (!this.#activeScanAbort) return false;
    this.#activeScanAbort.abort();
    return true;
  }

  cancelQuarantine(): boolean {
    if (!this.#activeQuarantineAbort) return false;
    this.#activeQuarantineAbort.abort();
    return true;
  }

  async runScan(trigger: "manual" | "scheduled" = "manual"): Promise<GuardianScanReport> {
    if (this.#scanning) {
      throw new Error("Ya hay un escaneo del Guardián del PC en curso.");
    }
    this.#scanning = true;
    const abortController = new AbortController();
    this.#activeScanAbort = abortController;
    this.#emitSnapshot();

    const startedAt = this.#now();
    try {
      const settings = this.#store.getState().settings;
      const roots = this.#resolveScanRoots(settings);
      const safetyContext = this.#safetyContext(settings);

      const defaultScanStartup = process.platform === "win32" ? scanWindowsStartupItems : scanUnixStartupItems;
      const defaultScanProcesses = process.platform === "win32" ? scanWindowsSuspiciousProcesses : scanUnixSuspiciousProcesses;

      const [fileResult, startupItems, suspiciousProcesses] = await Promise.all([
        scanUserFiles({
          roots,
          downloadsDir: this.#folderPaths.downloads,
          settings,
          safetyContext,
          now: this.#now,
          signal: abortController.signal,
        }),
        (this.#deps.scanStartupItems ?? defaultScanStartup)(),
        (this.#deps.scanProcesses ?? defaultScanProcesses)(),
      ]);

      const duplicateRecoverableBytes = fileResult.duplicates.reduce(
        (sum, group) => sum + group.recoverableBytes,
        0,
      );
      const unusedTotalBytes = fileResult.unusedFiles.reduce((sum, file) => sum + file.sizeBytes, 0);
      const largeTotalBytes = fileResult.largeFiles.reduce((sum, file) => sum + file.sizeBytes, 0);

      const report: GuardianScanReport = {
        id: `scan-${startedAt}`,
        scannedAt: this.#now(),
        durationMs: Math.max(0, this.#now() - startedAt),
        trialMode: settings.trialMode,
        scannedRoots: fileResult.scannedRoots,
        skippedProtectedCount: fileResult.skippedProtectedCount,
        totalFilesScanned: fileResult.totalFilesScanned,
        duplicates: fileResult.duplicates,
        unusedFiles: fileResult.unusedFiles,
        largeFiles: fileResult.largeFiles,
        startupItems,
        suspiciousProcesses,
        summary: {
          duplicateGroups: fileResult.duplicates.length,
          duplicateRecoverableBytes,
          unusedCount: fileResult.unusedFiles.length,
          unusedTotalBytes,
          largeCount: fileResult.largeFiles.length,
          largeTotalBytes,
          startupCount: startupItems.length,
          suspiciousProcessCount: suspiciousProcesses.length,
        },
      };

      this.#store.update((current) => ({
        ...current,
        lastReport: report,
        lastScheduledRunAt: trigger === "scheduled" ? report.scannedAt : current.lastScheduledRunAt,
      }));

      this.#recordHistory({
        action: "scan",
        mode: trigger === "scheduled" ? "auto" : "manual",
        targetPath: fileResult.scannedRoots.join(", ") || "Sin carpetas activas",
        detail: `Escaneados ${report.totalFilesScanned} archivos (${report.summary.duplicateGroups} grupos duplicados, ${report.summary.unusedCount} sin usar, ${report.summary.suspiciousProcessCount} procesos a revisar).`,
        status: "ok",
      });

      // Apply automatic policies ONLY when trialMode is OFF and NEVER for duplicates or permanent deletion.
      if (!settings.trialMode) {
        await this.#applyAutomaticPolicies(report, settings);
      }

      if (trigger === "scheduled" && this.#hasActionableFindings(report)) {
        const msg = this.#formatScheduledNotice(report);
        this.#lastAutoNotice = msg;
        this.#deps.onNotifyPet?.(msg, "warning");
      }

      return report;
    } finally {
      this.#scanning = false;
      this.#activeScanAbort = null;
      this.#emitSnapshot();
    }
  }

  async quarantineFiles(
    filePaths: readonly string[],
    reason: string,
    mode: GuardianActionMode | "manual" = "manual",
  ): Promise<{ readonly movedCount: number; readonly errors: readonly string[]; readonly snapshot: GuardianSnapshot }> {
    const settings = this.#store.getState().settings;
    if (settings.trialMode) {
      throw new Error("El Guardián está en modo prueba. Revisa el informe y desactiva el modo prueba para habilitar acciones.");
    }
    const safetyContext = this.#safetyContext(settings);
    const abortController = new AbortController();
    this.#activeQuarantineAbort = abortController;
    let movedCount = 0;
    const errors: string[] = [];
    let cancelled = false;

    const movedNormalized = new Set<string>();
    try {
      for (const filePath of filePaths) {
        if (abortController.signal.aborted) {
          cancelled = true;
          break;
        }
        try {
          const { item, fallbackNotice } = await moveFileToQuarantine({
            filePath,
            reason,
            localQuarantineDir: this.#localQuarantineDir,
            smbQuarantinePath: settings.smbQuarantinePath,
            retentionDays: settings.quarantineRetentionDays,
            safetyContext,
            now: this.#now,
            signal: abortController.signal,
          });
          movedCount += 1;
          movedNormalized.add(normalizeComparablePath(filePath));
          this.#store.update((current) => ({
            ...current,
            quarantineItems: [item, ...current.quarantineItems],
            lastReport: current.lastReport ? pruneFilesFromReport(current.lastReport, movedNormalized) : null,
          }));
          this.#recordHistory({
            action: "quarantine",
            mode,
            targetPath: filePath,
            destinationPath: item.quarantinePath,
            detail: fallbackNotice ? `${reason} (${fallbackNotice})` : reason,
            sizeBytes: item.sizeBytes,
            status: "ok",
            quarantineId: item.id,
          });
        } catch (error) {
          if (abortController.signal.aborted) {
            cancelled = true;
            break;
          }
          const message = error instanceof Error ? error.message : String(error);
          errors.push(`${filePath}: ${message}`);
          this.#recordHistory({
            action: "quarantine",
            mode,
            targetPath: filePath,
            detail: reason,
            status: "error",
            error: message,
          });
        }
      }
    } finally {
      if (this.#activeQuarantineAbort === abortController) {
        this.#activeQuarantineAbort = null;
      }
    }

    if (cancelled) {
      errors.push("Operación cancelada por el usuario. Los archivos no movidos siguen intactos en su sitio.");
    }

    if (movedCount > 0 && mode === "auto-notify") {
      const notice = `Guardián del PC movió ${movedCount} archivo(s) a cuarentena (${reason}). Puedes restaurarlos en 1 clic.`;
      this.#lastAutoNotice = notice;
      this.#deps.onNotifyPet?.(notice, "warning");
    }

    const snapshot = await this.getSnapshot();
    this.#deps.onSnapshotChanged?.(snapshot);
    return { movedCount, errors, snapshot };
  }

  /**
   * Moves confirmed files directly to the Windows Recycle Bin (frees space from
   * user folders when SMB quarantine is not used, while remaining recoverable).
   */
  async trashFilesDirectly(
    filePaths: readonly string[],
    reason: string,
  ): Promise<{ readonly trashedCount: number; readonly errors: readonly string[]; readonly snapshot: GuardianSnapshot }> {
    const settings = this.#store.getState().settings;
    if (settings.trialMode) {
      throw new Error("El Guardián está en modo prueba. Desactiva el modo prueba para habilitar acciones.");
    }
    const safetyContext = this.#safetyContext(settings);
    let trashedCount = 0;
    const errors: string[] = [];
    const removedNormalized = new Set<string>();

    for (const filePath of filePaths) {
      try {
        const forbidden = getForbiddenPathReason(filePath, safetyContext);
        if (forbidden) {
          throw new Error(`Operación bloqueada por seguridad: ${forbidden}`);
        }
        const info = await stat(filePath);
        if (!info.isFile()) {
          throw new Error("Solo se pueden enviar archivos individuales a la Papelera.");
        }
        await this.#deps.trashItem(filePath);
        trashedCount += 1;
        removedNormalized.add(normalizeComparablePath(filePath));
        this.#store.update((current) => ({
          ...current,
          lastReport: current.lastReport ? pruneFilesFromReport(current.lastReport, removedNormalized) : null,
        }));
        this.#recordHistory({
          action: "trash",
          mode: "manual",
          targetPath: filePath,
          destinationPath: "Papelera de Windows",
          detail: reason,
          sizeBytes: info.size,
          status: "ok",
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${filePath}: ${message}`);
        this.#recordHistory({
          action: "trash",
          mode: "manual",
          targetPath: filePath,
          detail: reason,
          status: "error",
          error: message,
        });
      }
    }

    const snapshot = await this.getSnapshot();
    this.#deps.onSnapshotChanged?.(snapshot);
    return { trashedCount, errors, snapshot };
  }

  /** Verifies that an SMB share path is formatted properly, reachable, and writable. */
  async testSmbConnection(
    rawPath: string,
  ): Promise<{ readonly ok: boolean; readonly message: string; readonly freeSpaceBytes?: number }> {
    let validated: string;
    try {
      validated = validateOptionalSmbPath(rawPath);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "Ruta SMB no válida." };
    }
    if (!validated) {
      return { ok: false, message: "Escribe primero la ruta SMB (por ejemplo \\\\192.168.1.50\\cuarentena)." };
    }
    try {
      await mkdir(validated, { recursive: true });
      await access(validated, constants.W_OK);
      let freeSpaceBytes: number | undefined;
      try {
        const fsInfo = await statfs(validated);
        const bytes = Number(fsInfo.bavail) * Number(fsInfo.bsize);
        if (Number.isFinite(bytes) && bytes >= 0) freeSpaceBytes = bytes;
      } catch {
        freeSpaceBytes = undefined;
      }
      const spaceText = freeSpaceBytes !== undefined ? ` (${formatBytesShort(freeSpaceBytes)} libres)` : "";
      return {
        ok: true,
        message: `Conexión SMB correcta y con permiso de escritura en ${validated}${spaceText}.`,
        ...(freeSpaceBytes !== undefined ? { freeSpaceBytes } : {}),
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: `No se pudo acceder o escribir en ${validated}. Abre la ruta una vez en el Explorador de Windows para guardar credenciales (${detail}).`,
      };
    }
  }

  async restoreQuarantineItem(id: string): Promise<{ readonly restoredPath: string; readonly snapshot: GuardianSnapshot }> {
    const item = this.#store.getState().quarantineItems.find((entry) => entry.id === id);
    if (!item) throw new Error("Elemento de cuarentena no encontrado.");

    const { restoredPath } = await restoreQuarantinedFile(item);
    this.#store.update((current) => ({
      ...current,
      quarantineItems: current.quarantineItems.map((entry) =>
        entry.id === id ? { ...entry, status: "restored" as const } : entry,
      ),
      history: current.history.map((entry) =>
        entry.quarantineId === id && entry.action === "quarantine"
          ? { ...entry, status: "restored" as const }
          : entry,
      ),
    }));
    this.#recordHistory({
      action: "restore",
      mode: "manual",
      targetPath: item.quarantinePath,
      destinationPath: restoredPath,
      detail: `Restaurado ${item.fileName} a su ubicación original.`,
      sizeBytes: item.sizeBytes,
      status: "ok",
      quarantineId: id,
    });
    const snapshot = await this.getSnapshot();
    this.#deps.onSnapshotChanged?.(snapshot);
    return { restoredPath, snapshot };
  }

  async trashQuarantineItem(
    id: string,
    mode: GuardianActionMode | "manual" = "manual",
  ): Promise<GuardianSnapshot> {
    const settings = this.#store.getState().settings;
    if (settings.trialMode) {
      throw new Error("Desactiva el modo prueba para mover elementos de cuarentena a la Papelera.");
    }
    const item = this.#store.getState().quarantineItems.find((entry) => entry.id === id);
    if (!item) throw new Error("Elemento de cuarentena no encontrado.");

    await trashQuarantinedFile(item, this.#deps.trashItem);
    this.#store.update((current) => ({
      ...current,
      quarantineItems: current.quarantineItems.map((entry) =>
        entry.id === id ? { ...entry, status: "trashed" as const } : entry,
      ),
    }));
    this.#recordHistory({
      action: "trash",
      mode,
      targetPath: item.originalPath,
      destinationPath: "Papelera de Windows",
      detail: `Enviado ${item.fileName} desde cuarentena a la Papelera de Windows.`,
      sizeBytes: item.sizeBytes,
      status: "ok",
      quarantineId: id,
    });
    const snapshot = await this.getSnapshot();
    this.#deps.onSnapshotChanged?.(snapshot);
    return snapshot;
  }

  async trashExpiredQuarantine(
    mode: GuardianActionMode | "manual" = "manual",
  ): Promise<{ readonly trashedCount: number; readonly snapshot: GuardianSnapshot }> {
    const nowMs = this.#now();
    const expired = this.#store.getState().quarantineItems.filter(
      (item) => item.status === "quarantined" && item.expiresAt <= nowMs,
    );
    let trashedCount = 0;
    for (const item of expired) {
      try {
        await this.trashQuarantineItem(item.id, mode);
        trashedCount += 1;
      } catch {
        continue;
      }
    }
    if (trashedCount > 0 && mode === "auto-notify") {
      const notice = `Guardián del PC envió ${trashedCount} archivo(s) caducados de cuarentena a la Papelera de Windows.`;
      this.#lastAutoNotice = notice;
      this.#deps.onNotifyPet?.(notice, "warning");
    }
    const snapshot = await this.getSnapshot();
    return { trashedCount, snapshot };
  }

  async permanentlyDeleteQuarantineItem(
    id: string,
    confirmedPermanentDelete: boolean,
  ): Promise<GuardianSnapshot> {
    const settings = this.#store.getState().settings;
    if (settings.trialMode) {
      throw new Error("Desactiva el modo prueba antes de realizar borrados.");
    }
    if (!confirmedPermanentDelete) {
      throw new Error("El borrado definitivo requiere una confirmación explícita adicional.");
    }
    const item = this.#store.getState().quarantineItems.find((entry) => entry.id === id);
    if (!item) throw new Error("Elemento de cuarentena no encontrado.");

    await permanentlyDeleteQuarantinedFile(item, confirmedPermanentDelete);
    this.#store.update((current) => ({
      ...current,
      quarantineItems: current.quarantineItems.map((entry) =>
        entry.id === id ? { ...entry, status: "deleted" as const } : entry,
      ),
    }));
    this.#recordHistory({
      action: "delete",
      mode: settings.actionPolicies.permanentDelete,
      targetPath: item.originalPath,
      detail: `Borrado definitivo confirmado de ${item.fileName}.`,
      sizeBytes: item.sizeBytes,
      status: "ok",
      quarantineId: id,
    });
    const snapshot = await this.getSnapshot();
    this.#deps.onSnapshotChanged?.(snapshot);
    return snapshot;
  }

  async disableStartupItem(entryId: string): Promise<GuardianSnapshot> {
    const state = this.#store.getState();
    if (state.settings.trialMode) {
      throw new Error("Desactiva el modo prueba antes de modificar programas de inicio.");
    }
    const entry = state.lastReport?.startupItems.find((item) => item.id === entryId);
    if (!entry) throw new Error("Elemento de inicio no encontrado en el último escaneo.");

    const backup = entry.source === "linux-autostart" || entry.source === "macos-launch-agent"
      ? await disableUnixStartupEntry(entry, this.#localQuarantineDir)
      : await disableWindowsStartupEntry(entry, this.#localQuarantineDir);
    this.#store.update((current) => ({
      ...current,
      disabledStartups: [backup, ...current.disabledStartups],
      lastReport: current.lastReport
        ? {
            ...current.lastReport,
            startupItems: current.lastReport.startupItems.map((item) =>
              item.id === entryId ? { ...item, enabled: false } : item,
            ),
          }
        : null,
    }));
    this.#recordHistory({
      action: "disable-startup",
      mode: "manual",
      targetPath: `${entry.source}: ${entry.name}`,
      detail: `Desactivado programa de inicio "${entry.name}" (reversible desde Historial).`,
      status: "ok",
      startupBackupId: backup.id,
    });
    const snapshot = await this.getSnapshot();
    this.#deps.onSnapshotChanged?.(snapshot);
    return snapshot;
  }

  async restoreStartupItem(backupId: string): Promise<GuardianSnapshot> {
    const backup = this.#store.getState().disabledStartups.find((item) => item.id === backupId);
    if (!backup) throw new Error("Copia de seguridad del elemento de inicio no encontrada.");

    if (backup.source === "linux-autostart" || backup.source === "macos-launch-agent") {
      await restoreUnixStartupEntry(backup);
    } else {
      await restoreWindowsStartupEntry(backup);
    }
    this.#store.update((current) => ({
      ...current,
      disabledStartups: current.disabledStartups.filter((item) => item.id !== backupId),
      history: current.history.map((entry) =>
        entry.startupBackupId === backupId && entry.action === "disable-startup"
          ? { ...entry, status: "restored" as const }
          : entry,
      ),
    }));
    this.#recordHistory({
      action: "enable-startup",
      mode: "manual",
      targetPath: `${backup.source}: ${backup.name}`,
      detail: `Reactivado programa de inicio "${backup.name}".`,
      status: "ok",
      startupBackupId: backupId,
    });
    const snapshot = await this.getSnapshot();
    this.#deps.onSnapshotChanged?.(snapshot);
    return snapshot;
  }

  /**
   * Uses the configured Strata text model ONLY to explain compact metadata
   * (name, path, size, publisher/signature) — NEVER reads or sends file contents.
   */
  async explainFinding(
    request: GuardianExplainRequest,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<GuardianExplainResult> {
    const model = this.#deps.getTextModel?.();
    if (!model) {
      return {
        subject: request.name,
        explanation: "No hay un modelo de IA configurado en Control Center > Asistente. Conecta Strata para ver explicaciones inteligentes.",
      };
    }

    const lines = [
      `Tipo: ${request.kind}`,
      `Nombre: ${request.name}`,
      request.path ? `Ruta: ${request.path}` : null,
      request.sizeBytes !== undefined ? `Tamaño: ${formatBytesShort(request.sizeBytes)}` : null,
      request.publisher ? `Editor/Firma: ${request.publisher}` : null,
      request.details ? `Detalles: ${request.details}` : null,
    ].filter((line): line is string => line !== null);

    try {
      const response = await model.generate(
        {
          messages: [
            {
              role: "system",
              content:
                "Eres Chibi, el Guardián del PC en Windows 11. Responde en español, de forma muy breve (3-4 frases máximo), clara y prudente. Explica qué suele ser el elemento y da una recomendación segura. Nunca inventes contenido de archivos ni sugieras borrar archivos del sistema.",
            },
            {
              role: "user",
              content: `Explica este hallazgo del Guardián del PC y dame una recomendación breve:\n${lines.join("\n")}`,
            },
          ],
          tools: [],
        },
        signal,
      );
      const explanation = response.type === "text" && response.text.trim()
        ? response.text.trim()
        : "No se recibió explicación del modelo.";
      this.#recordHistory({
        action: "explain",
        mode: "manual",
        targetPath: request.path ?? request.name,
        detail: `Consulta de explicación a Strata para "${request.name}".`,
        status: "ok",
      });
      return { subject: request.name, explanation };
    } catch {
      return {
        subject: request.name,
        explanation: "No pude contactar con Strata ahora mismo. Comprueba que el servidor esté encendido e inténtalo de nuevo.",
      };
    }
  }

  /** Compact read-only summary exposed to Chibi's Assistant capabilities. */
  getCompactSummaryForAssistant(): Record<string, unknown> {
    const state = this.#store.getState();
    const report = state.lastReport;
    const activeQuarantine = state.quarantineItems.filter((item) => item.status === "quarantined");
    return {
      trialMode: state.settings.trialMode,
      schedule: state.settings.schedule,
      quarantineCount: activeQuarantine.length,
      lastScan: report
        ? {
            scannedAt: new Date(report.scannedAt).toISOString(),
            totalFilesScanned: report.totalFilesScanned,
            duplicateGroups: report.summary.duplicateGroups,
            duplicateRecoverable: formatBytesShort(report.summary.duplicateRecoverableBytes),
            unusedCount: report.summary.unusedCount,
            unusedTotal: formatBytesShort(report.summary.unusedTotalBytes),
            largeCount: report.summary.largeCount,
            startupCount: report.summary.startupCount,
            suspiciousProcessCount: report.summary.suspiciousProcessCount,
            topLargeFiles: report.largeFiles.slice(0, 5).map((f) => ({
              name: f.name,
              size: formatBytesShort(f.sizeBytes),
            })),
            topSuspiciousProcesses: report.suspiciousProcesses.slice(0, 5).map((p) => ({
              name: p.name,
              memoryMb: p.memoryMb,
              signed: p.signed,
              reasons: p.reasons,
            })),
          }
        : null,
      note: "Todas las acciones de limpieza y cuarentena se confirman desde Control Center > Guardián del PC.",
    };
  }

  async #applyAutomaticPolicies(report: GuardianScanReport, settings: GuardianSettings): Promise<void> {
    // IMPORTANT: Duplicates are NEVER auto-quarantined because the user must always choose which copy to keep.
    // Auto quarantine (if explicitly enabled by user) applies ONLY to unused files that are NOT part of any duplicate group.
    const duplicatePaths = new Set(
      report.duplicates.flatMap((group) => group.files.map((file) => file.path.toLowerCase())),
    );
    if (
      (settings.actionPolicies.quarantine === "auto" || settings.actionPolicies.quarantine === "auto-notify")
      && report.unusedFiles.length > 0
    ) {
      const safeUnused = report.unusedFiles
        .filter((file) => !duplicatePaths.has(file.path.toLowerCase()))
        .map((file) => file.path);
      if (safeUnused.length > 0) {
        await this.quarantineFiles(
          safeUnused,
          `Sin usar durante más de ${settings.unusedMonths} meses (automático)`,
          settings.actionPolicies.quarantine,
        );
      }
    }

    if (
      settings.actionPolicies.emptyExpiredQuarantine === "auto"
      || settings.actionPolicies.emptyExpiredQuarantine === "auto-notify"
    ) {
      await this.trashExpiredQuarantine(settings.actionPolicies.emptyExpiredQuarantine);
    }
  }

  async #checkScheduledScan(): Promise<void> {
    if (this.#scanning) return;
    const state = this.#store.getState();
    const intervalMs = SCHEDULE_INTERVAL_MS[state.settings.schedule];
    if (!intervalMs) return;
    const lastRun = state.lastScheduledRunAt ?? state.lastReport?.scannedAt ?? 0;
    if (this.#now() - lastRun >= intervalMs) {
      try {
        await this.runScan("scheduled");
      } catch {
        return;
      }
    }
  }

  #resolveScanRoots(settings: GuardianSettings): string[] {
    const roots: string[] = [];
    if (settings.folders.downloads) roots.push(this.#folderPaths.downloads);
    if (settings.folders.desktop) roots.push(this.#folderPaths.desktop);
    if (settings.folders.documents) roots.push(this.#folderPaths.documents);
    if (settings.folders.pictures) roots.push(this.#folderPaths.pictures);
    if (settings.folders.videos) roots.push(this.#folderPaths.videos);
    for (const custom of settings.folders.customPaths) {
      if (custom.trim()) roots.push(custom.trim());
    }
    return [...new Set(roots)];
  }

  #safetyContext(settings: GuardianSettings): PathSafetyContext {
    return {
      protectedPaths: settings.protectedPaths,
      quarantineDirs: [this.#localQuarantineDir, settings.smbQuarantinePath].filter(Boolean),
      appDataPaths: this.#folderPaths.appDataPaths,
    };
  }

  #hasActionableFindings(report: GuardianScanReport): boolean {
    return (
      report.summary.duplicateGroups > 0
      || report.summary.unusedCount > 0
      || report.summary.suspiciousProcessCount > 0
    );
  }

  #formatScheduledNotice(report: GuardianScanReport): string {
    const parts: string[] = [];
    if (report.summary.duplicateGroups > 0) {
      parts.push(`${formatBytesShort(report.summary.duplicateRecoverableBytes)} en duplicados`);
    }
    if (report.summary.unusedCount > 0) {
      parts.push(`${report.summary.unusedCount} archivos sin usar`);
    }
    if (report.summary.suspiciousProcessCount > 0) {
      parts.push(`${report.summary.suspiciousProcessCount} procesos por revisar`);
    }
    return `Revisión semanal lista: ${parts.join(", ")}.`;
  }

  #recordHistory(entry: Omit<GuardianHistoryEntry, "id" | "timestamp">): void {
    const nowMs = this.#now();
    this.#store.appendHistory({
      id: `h-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: nowMs,
      ...entry,
    });
  }

  #buildSnapshot(): GuardianSnapshot {
    const state = this.#store.getState();
    const intervalMs = SCHEDULE_INTERVAL_MS[state.settings.schedule];
    const baseTime = state.lastScheduledRunAt ?? state.lastReport?.scannedAt ?? this.#now();
    return {
      settings: state.settings,
      localQuarantineDir: this.#localQuarantineDir,
      activeQuarantineTarget: this.#activeQuarantineTarget,
      activeQuarantineKind: this.#activeQuarantineKind,
      lastReport: state.lastReport,
      scanning: this.#scanning,
      quarantineItems: state.quarantineItems,
      disabledStartups: state.disabledStartups,
      history: state.history,
      nextScheduledScanAt: intervalMs ? baseTime + intervalMs : null,
      lastAutoNotice: this.#lastAutoNotice,
    };
  }

  #emitSnapshot(): void {
    this.#deps.onSnapshotChanged?.(this.#buildSnapshot());
  }
}
