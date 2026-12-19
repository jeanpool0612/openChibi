import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";

import { writeAtomicJson } from "../shared/atomic-json-store.js";

export type PortableModeSource = "electron-builder" | "env" | "flag" | "marker" | "none";

export interface PortableModeContext {
  readonly active: boolean;
  readonly baseDir: string | null;
  readonly dataDir: string | null;
  readonly source: PortableModeSource;
  readonly shouldOverrideUserData: boolean;
}

export interface PortableNoticeState {
  readonly acknowledgedMachines: readonly string[];
}

export interface PortableStatusSnapshot {
  readonly active: boolean;
  readonly dataDir: string | null;
  readonly showApiKeyNotice: boolean;
  readonly isNewMachine: boolean;
  readonly hasUnreadableSecrets: boolean;
}

const PORTABLE_DATA_DIR_NAME = "data";
const PORTABLE_MARKER_FILE_NAME = "portable.flag";
const PORTABLE_STATE_FILE_NAME = "portable-state.json";

let currentPortableContext: PortableModeContext = {
  active: false,
  baseDir: null,
  dataDir: null,
  source: "none",
  shouldOverrideUserData: false,
};

export function hasExplicitUserDataDirArg(argv: readonly string[]): boolean {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--user-data-dir" || arg.startsWith("--user-data-dir=")) {
      return true;
    }
  }
  return false;
}

export function resolvePortableModeContext(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly argv: readonly string[];
  readonly execPath: string;
  readonly existsSync?: (path: string) => boolean;
}): PortableModeContext {
  const checkExists = options.existsSync ?? existsSync;
  const explicitUserData = hasExplicitUserDataDirArg(options.argv);

  const builderDir = options.env.PORTABLE_EXECUTABLE_DIR?.trim();
  if (builderDir) {
    const baseDir = resolve(builderDir);
    return {
      active: true,
      baseDir,
      dataDir: join(baseDir, PORTABLE_DATA_DIR_NAME),
      source: "electron-builder",
      shouldOverrideUserData: !explicitUserData,
    };
  }

  const explicitPortableDir = options.env.CHIBI_PORTABLE_DIR?.trim();
  if (explicitPortableDir) {
    const baseDir = resolve(explicitPortableDir);
    return {
      active: true,
      baseDir,
      dataDir: join(baseDir, PORTABLE_DATA_DIR_NAME),
      source: "env",
      shouldOverrideUserData: !explicitUserData,
    };
  }

  const hasPortableArg = options.argv.includes("--portable") || options.env.CHIBI_PORTABLE === "1";
  const execDir = resolve(dirname(options.execPath));
  if (hasPortableArg) {
    return {
      active: true,
      baseDir: execDir,
      dataDir: join(execDir, PORTABLE_DATA_DIR_NAME),
      source: "flag",
      shouldOverrideUserData: !explicitUserData,
    };
  }

  if (checkExists(join(execDir, PORTABLE_MARKER_FILE_NAME))) {
    return {
      active: true,
      baseDir: execDir,
      dataDir: join(execDir, PORTABLE_DATA_DIR_NAME),
      source: "marker",
      shouldOverrideUserData: !explicitUserData,
    };
  }

  return {
    active: false,
    baseDir: null,
    dataDir: null,
    source: "none",
    shouldOverrideUserData: false,
  };
}

export function configurePortableModeBeforeReady(
  appLike: { setPath(name: "userData", path: string): void },
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly argv?: readonly string[];
    readonly execPath?: string;
    readonly existsSync?: (path: string) => boolean;
    readonly mkdirSync?: (path: string, opts: { recursive: boolean }) => void;
  } = {},
): PortableModeContext {
  const context = resolvePortableModeContext({
    env: options.env ?? process.env,
    argv: options.argv ?? process.argv,
    execPath: options.execPath ?? process.execPath,
    existsSync: options.existsSync,
  });
  currentPortableContext = context;
  if (context.active && context.shouldOverrideUserData && context.dataDir) {
    const makeDir = options.mkdirSync ?? ((dir, opts) => { mkdirSync(dir, opts); });
    makeDir(context.dataDir, { recursive: true });
    appLike.setPath("userData", context.dataDir);
  }
  return context;
}

export function getPortableModeContext(): PortableModeContext {
  return currentPortableContext;
}

export function isPortableMode(): boolean {
  return currentPortableContext.active;
}

export function _setPortableModeContextForTesting(context: PortableModeContext | null): void {
  currentPortableContext = context ?? {
    active: false,
    baseDir: null,
    dataDir: null,
    source: "none",
    shouldOverrideUserData: false,
  };
}

export function currentPortableMachineId(hostNameOverride?: string): string {
  const raw = (hostNameOverride ?? hostname()).trim().toLowerCase();
  return raw || "unknown-host";
}

function portableStatePath(userDataDir: string): string {
  return join(userDataDir, PORTABLE_STATE_FILE_NAME);
}

export function readPortableNoticeState(userDataDir: string): PortableNoticeState {
  const filePath = portableStatePath(userDataDir);
  try {
    if (!existsSync(filePath)) return { acknowledgedMachines: [] };
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { acknowledgedMachines: [] };
    }
    const list = (parsed as { acknowledgedMachines?: unknown }).acknowledgedMachines;
    if (!Array.isArray(list)) return { acknowledgedMachines: [] };
    const normalized = list
      .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .map((entry) => entry.trim().toLowerCase());
    return { acknowledgedMachines: [...new Set(normalized)] };
  } catch {
    return { acknowledgedMachines: [] };
  }
}

export function buildPortableStatusSnapshot(options: {
  readonly context: PortableModeContext;
  readonly userDataDir: string;
  readonly machineId?: string;
  readonly hasUnreadableSecrets?: boolean;
}): PortableStatusSnapshot {
  if (!options.context.active) {
    return {
      active: false,
      dataDir: null,
      showApiKeyNotice: false,
      isNewMachine: false,
      hasUnreadableSecrets: false,
    };
  }
  const machineId = currentPortableMachineId(options.machineId);
  const noticeState = readPortableNoticeState(options.userDataDir);
  const acknowledgedHere = noticeState.acknowledgedMachines.includes(machineId);
  const isNewMachine = noticeState.acknowledgedMachines.length > 0 && !acknowledgedHere;
  const hasUnreadableSecrets = Boolean(options.hasUnreadableSecrets);
  return {
    active: true,
    dataDir: options.context.shouldOverrideUserData ? options.context.dataDir : options.userDataDir,
    showApiKeyNotice: !acknowledgedHere || hasUnreadableSecrets,
    isNewMachine,
    hasUnreadableSecrets,
  };
}

export function acknowledgePortableApiKeyNotice(userDataDir: string, machineIdOverride?: string): PortableNoticeState {
  const machineId = currentPortableMachineId(machineIdOverride);
  const current = readPortableNoticeState(userDataDir);
  if (current.acknowledgedMachines.includes(machineId)) return current;
  const next: PortableNoticeState = {
    acknowledgedMachines: [...current.acknowledgedMachines, machineId],
  };
  writeAtomicJson(portableStatePath(userDataDir), next);
  return next;
}
