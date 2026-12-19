import type { BrowserWindow } from "electron";

import { debug, error as logError, getLogFilePath, info, warn } from "../shared/logger.js";

export type PetWindowDiagnosticSeverity = "trace" | "info" | "warn" | "error";

export interface PetWindowStateSnapshot {
  readonly windowId: number;
  readonly destroyed: boolean;
  readonly visible?: boolean;
  readonly minimized?: boolean;
  readonly alwaysOnTop?: boolean;
  readonly opacity?: number;
  readonly focusable?: boolean;
  readonly focused?: boolean;
  readonly bounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

export interface RendererRecoveryBudget {
  /** Returns the delay in ms for the next recovery attempt, or null if the crash budget is exhausted. */
  recordFailure(now?: number): number | null;
  reset(): void;
}

let diagnosticsPreferenceEnabled = false;

export function isPetWindowDiagnosticsEnabled(): boolean {
  return diagnosticsPreferenceEnabled || process.env.OPENPETS_PET_DIAGNOSTICS === "1";
}

export function setPetWindowDiagnosticsEnabled(enabled: boolean): void {
  const previous = isPetWindowDiagnosticsEnabled();
  diagnosticsPreferenceEnabled = enabled;
  const current = isPetWindowDiagnosticsEnabled();
  if (previous !== current) {
    info("pet.window", current ? "[diag] pet window diagnostics enabled" : "[diag] pet window diagnostics disabled", {
      platform: process.platform,
      logFile: getLogFilePath(),
      envOverride: process.env.OPENPETS_PET_DIAGNOSTICS === "1",
    });
  }
}

/**
 * Resolve the Electron always-on-top level for pet windows.
 * On Windows and Linux, "screen-saver" keeps the pet above the taskbar and
 * borderless windows without toggling topmost off first.
 */
export function resolvePetAlwaysOnTopLevel(platform: NodeJS.Platform): "screen-saver" | "floating" {
  return platform === "win32" || platform === "linux" ? "screen-saver" : "floating";
}

/**
 * On Windows, calling setAlwaysOnTop(false) before setAlwaysOnTop(true) removes
 * WS_EX_TOPMOST on every tick, dropping transparent pet windows behind active
 * maximized or borderless fullscreen apps. Never toggle off before reasserting.
 */
export function shouldResetAlwaysOnTopBeforeReassert(_platform: NodeJS.Platform): boolean {
  return false;
}

/** Bounded crash-recovery budget so a broken GPU/renderer cannot spin in a reload loop. */
export function createRendererRecoveryBudget(options: {
  readonly maxAttempts?: number;
  readonly windowMs?: number;
  readonly baseDelayMs?: number;
} = {}): RendererRecoveryBudget {
  const maxAttempts = options.maxAttempts ?? 4;
  const windowMs = options.windowMs ?? 60_000;
  const baseDelayMs = options.baseDelayMs ?? 400;
  const failureTimestamps: number[] = [];

  return {
    recordFailure(now = Date.now()): number | null {
      while (failureTimestamps.length > 0 && now - failureTimestamps[0] > windowMs) {
        failureTimestamps.shift();
      }
      if (failureTimestamps.length >= maxAttempts) {
        return null;
      }
      failureTimestamps.push(now);
      const attemptIndex = failureTimestamps.length - 1;
      return Math.min(baseDelayMs * Math.pow(2, attemptIndex), 5_000);
    },
    reset(): void {
      failureTimestamps.length = 0;
    },
  };
}

function safeRead<T>(reader: () => T): T | undefined {
  try {
    return reader();
  } catch {
    return undefined;
  }
}

export function snapshotPetWindowState(window: BrowserWindow): PetWindowStateSnapshot {
  if (window.isDestroyed()) {
    return { windowId: -1, destroyed: true };
  }
  return {
    windowId: window.id,
    destroyed: false,
    visible: safeRead(() => window.isVisible()),
    minimized: safeRead(() => window.isMinimized()),
    alwaysOnTop: safeRead(() => window.isAlwaysOnTop()),
    opacity: safeRead(() => window.getOpacity()),
    focusable: safeRead(() => window.isFocusable()),
    focused: safeRead(() => window.isFocused()),
    bounds: safeRead(() => window.getBounds()),
  };
}

/**
 * Record a pet-window diagnostic event.
 * - "error" / "warn" / "info" are always persisted so unexpected hides, Z-order
 *   drops, renderer/GPU crashes, and recoveries are always captured.
 * - "trace" events are promoted to INFO when diagnostics mode is enabled in
 *   Settings (or OPENPETS_PET_DIAGNOSTICS=1), and stay DEBUG otherwise.
 */
export function recordPetWindowDiagnostic(
  event: string,
  fields: Record<string, unknown> = {},
  severity: PetWindowDiagnosticSeverity = "trace",
): void {
  const message = `[diag] ${event}`;
  if (severity === "error") {
    logError("pet.window", message, fields);
    return;
  }
  if (severity === "warn") {
    warn("pet.window", message, fields);
    return;
  }
  if (severity === "info" || isPetWindowDiagnosticsEnabled()) {
    info("pet.window", message, fields);
    return;
  }
  debug("pet.window", message, fields);
}
