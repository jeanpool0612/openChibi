/**
 * Pure PC Guardian types shared between main process, Control Center IPC,
 * renderer UI, and tests. Zero Node.js or Electron imports.
 */

export type GuardianActionMode = "ask" | "auto-notify" | "auto";

/** Permanent deletion can never run silently; it caps at "auto-notify" and still requires extra confirmation. */
export type GuardianDeleteMode = "ask" | "auto-notify";

export type GuardianActionPolicies = {
  readonly quarantine: GuardianActionMode;
  readonly disableStartup: GuardianActionMode;
  readonly emptyExpiredQuarantine: GuardianActionMode;
  readonly permanentDelete: GuardianDeleteMode;
};

export type GuardianScanFolders = {
  readonly downloads: boolean;
  readonly desktop: boolean;
  readonly documents: boolean;
  readonly pictures: boolean;
  readonly videos: boolean;
  readonly customPaths: readonly string[];
};

export type GuardianScheduleFrequency = "off" | "daily" | "weekly" | "monthly";

export type GuardianSettings = {
  /** Starts in dry-run mode on first launch so the user can review findings before enabling actions. */
  readonly trialMode: boolean;
  readonly folders: GuardianScanFolders;
  readonly unusedMonths: number;
  readonly quarantineRetentionDays: number;
  readonly largeFileMinMb: number;
  /** Optional SMB destination (e.g. \\\\192.168.1.50\\cuarentena). Falls back to local quarantine if unreachable. */
  readonly smbQuarantinePath: string;
  readonly protectedPaths: readonly string[];
  /** Whole-word keywords excluded from scans (class notes, university, projects, etc.). */
  readonly excludeKeywords: readonly string[];
  readonly schedule: GuardianScheduleFrequency;
  readonly actionPolicies: GuardianActionPolicies;
};

export type GuardianSettingsPatch = {
  readonly trialMode?: boolean;
  readonly folders?: Partial<GuardianScanFolders>;
  readonly unusedMonths?: number;
  readonly quarantineRetentionDays?: number;
  readonly largeFileMinMb?: number;
  readonly smbQuarantinePath?: string;
  readonly protectedPaths?: readonly string[];
  readonly excludeKeywords?: readonly string[];
  readonly schedule?: GuardianScheduleFrequency;
  readonly actionPolicies?: Partial<GuardianActionPolicies>;
};

export type GuardianFileEntry = {
  readonly path: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly atimeMs: number;
  /** Most recent of mtimeMs and atimeMs so stale Windows atime never flags active files as unused. */
  readonly lastActivityMs: number;
  readonly extension: string;
};

export type GuardianDuplicateGroup = {
  readonly id: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly recoverableBytes: number;
  readonly suggestedKeepPath: string;
  readonly suggestedKeepReason: string;
  readonly files: readonly GuardianFileEntry[];
};

export type GuardianStartupSource =
  | "hkcu-run"
  | "hkcu-runonce"
  | "hklm-run"
  | "hklm-runonce"
  | "startup-folder"
  | "scheduled-task"
  | "linux-autostart"
  | "macos-launch-agent";

export type GuardianStartupEntry = {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly source: GuardianStartupSource;
  readonly location: string;
  readonly enabled: boolean;
  readonly canDisable: boolean;
  readonly publisher?: string;
};

export type GuardianProcessSignatureStatus = "signed" | "unsigned" | "unknown";

export type GuardianProcessFinding = {
  readonly pid: number;
  readonly name: string;
  readonly executablePath: string;
  readonly memoryMb: number;
  readonly cpuSeconds: number;
  readonly signed: GuardianProcessSignatureStatus;
  readonly publisher?: string;
  readonly reasons: readonly string[];
};

export type GuardianScanSummary = {
  readonly duplicateGroups: number;
  readonly duplicateRecoverableBytes: number;
  readonly unusedCount: number;
  readonly unusedTotalBytes: number;
  readonly largeCount: number;
  readonly largeTotalBytes: number;
  readonly startupCount: number;
  readonly suspiciousProcessCount: number;
};

export type GuardianScanReport = {
  readonly id: string;
  readonly scannedAt: number;
  readonly durationMs: number;
  readonly trialMode: boolean;
  readonly scannedRoots: readonly string[];
  readonly skippedProtectedCount: number;
  readonly totalFilesScanned: number;
  readonly duplicates: readonly GuardianDuplicateGroup[];
  readonly unusedFiles: readonly GuardianFileEntry[];
  readonly largeFiles: readonly GuardianFileEntry[];
  readonly startupItems: readonly GuardianStartupEntry[];
  readonly suspiciousProcesses: readonly GuardianProcessFinding[];
  readonly summary: GuardianScanSummary;
};

export type GuardianQuarantineStorageKind = "local" | "smb";
export type GuardianQuarantineStatus = "quarantined" | "restored" | "trashed" | "deleted";

export type GuardianQuarantineItem = {
  readonly id: string;
  readonly originalPath: string;
  readonly fileName: string;
  readonly quarantinePath: string;
  readonly storageKind: GuardianQuarantineStorageKind;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly quarantinedAt: number;
  readonly expiresAt: number;
  readonly reason: string;
  readonly status: GuardianQuarantineStatus;
};

export type GuardianHistoryAction =
  | "scan"
  | "quarantine"
  | "restore"
  | "trash"
  | "delete"
  | "disable-startup"
  | "enable-startup"
  | "explain"
  | "trial-mode-exit";

export type GuardianHistoryEntry = {
  readonly id: string;
  readonly timestamp: number;
  readonly action: GuardianHistoryAction;
  readonly mode: GuardianActionMode | "manual";
  readonly targetPath: string;
  readonly destinationPath?: string;
  readonly detail: string;
  readonly sizeBytes?: number;
  readonly status: "ok" | "error" | "restored";
  readonly quarantineId?: string;
  readonly startupBackupId?: string;
  readonly error?: string;
};

export type GuardianDisabledStartupBackup = {
  readonly id: string;
  readonly name: string;
  readonly source: GuardianStartupSource;
  readonly location: string;
  readonly command: string;
  readonly disabledAt: number;
};

export type GuardianSnapshot = {
  readonly settings: GuardianSettings;
  readonly localQuarantineDir: string;
  readonly activeQuarantineTarget: string;
  readonly activeQuarantineKind: GuardianQuarantineStorageKind;
  readonly lastReport: GuardianScanReport | null;
  readonly scanning: boolean;
  readonly quarantineItems: readonly GuardianQuarantineItem[];
  readonly disabledStartups: readonly GuardianDisabledStartupBackup[];
  readonly history: readonly GuardianHistoryEntry[];
  readonly nextScheduledScanAt: number | null;
  readonly lastAutoNotice: string | null;
};

export type GuardianExplainRequest = {
  readonly kind: "startup" | "process" | "file" | "report-summary";
  readonly name: string;
  readonly path?: string;
  readonly sizeBytes?: number;
  readonly publisher?: string;
  readonly details?: string;
};

export type GuardianExplainResult = {
  readonly subject: string;
  readonly explanation: string;
};

export const DEFAULT_GUARDIAN_EXCLUDE_KEYWORDS: readonly string[] = Object.freeze([
  "clase",
  "clases",
  "apuntes",
  "universidad",
  "uni",
  "curso",
  "asignatura",
  "tarea",
  "tareas",
  "practica",
  "practicas",
  "examen",
  "examenes",
  "tfg",
  "tfm",
  "grado",
  "fp",
]);

export const DEFAULT_GUARDIAN_SETTINGS: GuardianSettings = Object.freeze({
  trialMode: false,
  folders: Object.freeze({
    downloads: true,
    desktop: true,
    documents: false,
    pictures: false,
    videos: false,
    customPaths: Object.freeze([]),
  }),
  unusedMonths: 6,
  quarantineRetentionDays: 30,
  largeFileMinMb: 100,
  smbQuarantinePath: "",
  protectedPaths: Object.freeze([]),
  excludeKeywords: DEFAULT_GUARDIAN_EXCLUDE_KEYWORDS,
  schedule: "weekly",
  actionPolicies: Object.freeze({
    quarantine: "ask",
    disableStartup: "ask",
    emptyExpiredQuarantine: "ask",
    permanentDelete: "ask",
  }),
});
