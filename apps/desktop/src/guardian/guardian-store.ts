import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeAtomicJson } from "../shared/atomic-json-store.js";
import {
  DEFAULT_GUARDIAN_EXCLUDE_KEYWORDS,
  DEFAULT_GUARDIAN_SETTINGS,
  type GuardianActionMode,
  type GuardianActionPolicies,
  type GuardianDeleteMode,
  type GuardianDisabledStartupBackup,
  type GuardianHistoryEntry,
  type GuardianQuarantineItem,
  type GuardianScanReport,
  type GuardianScheduleFrequency,
  type GuardianSettings,
  type GuardianSettingsPatch,
} from "./guardian-contract.js";
import { validateOptionalSmbPath } from "./guardian-safety.js";

const STORE_FILENAME = "openpets-pc-guardian.json";
const MAX_HISTORY_ENTRIES = 500;
const STORE_VERSION = 1;

export type GuardianPersistedState = {
  readonly version: typeof STORE_VERSION;
  readonly settings: GuardianSettings;
  readonly quarantineItems: readonly GuardianQuarantineItem[];
  readonly disabledStartups: readonly GuardianDisabledStartupBackup[];
  readonly history: readonly GuardianHistoryEntry[];
  readonly lastReport: GuardianScanReport | null;
  readonly lastScheduledRunAt: number | null;
};

const defaultPersistedState: GuardianPersistedState = {
  version: STORE_VERSION,
  settings: DEFAULT_GUARDIAN_SETTINGS,
  quarantineItems: [],
  disabledStartups: [],
  history: [],
  lastReport: null,
  lastScheduledRunAt: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function normalizeActionMode(value: unknown, fallback: GuardianActionMode): GuardianActionMode {
  return value === "ask" || value === "auto-notify" || value === "auto" ? value : fallback;
}

function normalizeDeleteMode(value: unknown, fallback: GuardianDeleteMode): GuardianDeleteMode {
  // Permanent deletion can NEVER be silent "auto"; cap at "auto-notify".
  return value === "ask" || value === "auto-notify" ? value : fallback;
}

function normalizeSchedule(value: unknown, fallback: GuardianScheduleFrequency): GuardianScheduleFrequency {
  return value === "off" || value === "daily" || value === "weekly" || value === "monthly" ? value : fallback;
}

function normalizeStringList(value: unknown, fallback: readonly string[], maxItems = 100): readonly string[] {
  if (!Array.isArray(value)) return fallback;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizeGuardianSettings(raw: unknown): GuardianSettings {
  const input = isRecord(raw) ? raw : {};
  const rawFolders = isRecord(input.folders) ? input.folders : {};
  const rawPolicies = isRecord(input.actionPolicies) ? input.actionPolicies : {};

  let smbPath = DEFAULT_GUARDIAN_SETTINGS.smbQuarantinePath;
  if (typeof input.smbQuarantinePath === "string") {
    try {
      smbPath = validateOptionalSmbPath(input.smbQuarantinePath);
    } catch {
      smbPath = "";
    }
  }

  const actionPolicies: GuardianActionPolicies = {
    quarantine: normalizeActionMode(rawPolicies.quarantine, "ask"),
    disableStartup: normalizeActionMode(rawPolicies.disableStartup, "ask"),
    emptyExpiredQuarantine: normalizeActionMode(rawPolicies.emptyExpiredQuarantine, "ask"),
    permanentDelete: normalizeDeleteMode(rawPolicies.permanentDelete, "ask"),
  };

  return {
    trialMode: typeof input.trialMode === "boolean" ? input.trialMode : DEFAULT_GUARDIAN_SETTINGS.trialMode,
    folders: {
      downloads: typeof rawFolders.downloads === "boolean" ? rawFolders.downloads : true,
      desktop: typeof rawFolders.desktop === "boolean" ? rawFolders.desktop : true,
      documents: typeof rawFolders.documents === "boolean" ? rawFolders.documents : false,
      pictures: typeof rawFolders.pictures === "boolean" ? rawFolders.pictures : false,
      videos: typeof rawFolders.videos === "boolean" ? rawFolders.videos : false,
      customPaths: normalizeStringList(rawFolders.customPaths, [], 30),
    },
    unusedMonths: clampInteger(input.unusedMonths, DEFAULT_GUARDIAN_SETTINGS.unusedMonths, 1, 60),
    quarantineRetentionDays: clampInteger(
      input.quarantineRetentionDays,
      DEFAULT_GUARDIAN_SETTINGS.quarantineRetentionDays,
      1,
      365,
    ),
    largeFileMinMb: clampInteger(input.largeFileMinMb, DEFAULT_GUARDIAN_SETTINGS.largeFileMinMb, 10, 10_240),
    smbQuarantinePath: smbPath,
    protectedPaths: normalizeStringList(input.protectedPaths, [], 60),
    excludeKeywords: normalizeStringList(input.excludeKeywords, DEFAULT_GUARDIAN_EXCLUDE_KEYWORDS, 120),
    schedule: normalizeSchedule(input.schedule, DEFAULT_GUARDIAN_SETTINGS.schedule),
    actionPolicies,
  };
}

export function applyGuardianSettingsPatch(
  current: GuardianSettings,
  patch: GuardianSettingsPatch,
): GuardianSettings {
  const nextSmb = patch.smbQuarantinePath !== undefined
    ? validateOptionalSmbPath(patch.smbQuarantinePath)
    : current.smbQuarantinePath;

  const rawDeleteMode = patch.actionPolicies?.permanentDelete as unknown;
  if (rawDeleteMode === "auto") {
    throw new Error("El borrado definitivo no permite modo Automático silencioso (máximo Automático con aviso).");
  }

  return normalizeGuardianSettings({
    ...current,
    ...patch,
    smbQuarantinePath: nextSmb,
    folders: {
      ...current.folders,
      ...(patch.folders ?? {}),
    },
    actionPolicies: {
      ...current.actionPolicies,
      ...(patch.actionPolicies ?? {}),
    },
  });
}

export class GuardianStore {
  readonly #filePath: string;
  #state: GuardianPersistedState;

  constructor(userDataPath: string) {
    this.#filePath = join(userDataPath, STORE_FILENAME);
    this.#state = this.#load();
  }

  getState(): GuardianPersistedState {
    return this.#state;
  }

  update(updater: (current: GuardianPersistedState) => GuardianPersistedState): GuardianPersistedState {
    const next = updater(this.#state);
    this.#state = {
      ...next,
      version: STORE_VERSION,
      history: next.history.slice(0, MAX_HISTORY_ENTRIES),
    };
    writeAtomicJson(this.#filePath, this.#state);
    return this.#state;
  }

  appendHistory(entry: GuardianHistoryEntry): GuardianPersistedState {
    return this.update((current) => ({
      ...current,
      history: [entry, ...current.history].slice(0, MAX_HISTORY_ENTRIES),
    }));
  }

  #load(): GuardianPersistedState {
    if (!existsSync(this.#filePath)) return defaultPersistedState;
    try {
      const parsed = JSON.parse(readFileSync(this.#filePath, "utf8")) as unknown;
      if (!isRecord(parsed)) return defaultPersistedState;
      return {
        version: STORE_VERSION,
        settings: normalizeGuardianSettings(parsed.settings),
        quarantineItems: Array.isArray(parsed.quarantineItems)
          ? (parsed.quarantineItems as GuardianQuarantineItem[])
          : [],
        disabledStartups: Array.isArray(parsed.disabledStartups)
          ? (parsed.disabledStartups as GuardianDisabledStartupBackup[])
          : [],
        history: Array.isArray(parsed.history)
          ? (parsed.history as GuardianHistoryEntry[]).slice(0, MAX_HISTORY_ENTRIES)
          : [],
        lastReport: isRecord(parsed.lastReport) ? (parsed.lastReport as unknown as GuardianScanReport) : null,
        lastScheduledRunAt: typeof parsed.lastScheduledRunAt === "number" ? parsed.lastScheduledRunAt : null,
      };
    } catch {
      return defaultPersistedState;
    }
  }
}
