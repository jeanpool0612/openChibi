import { getAppStateSnapshot } from "../state/state-store.js";
import {
  CHIBI_MODES,
  shouldAllowPluginAlertInMode,
  type ChibiModeId,
  type ChibiModeSnapshot,
  type PluginAlertGateOptions,
} from "./chibi-modes-contract.js";

/**
 * Dependency-light mode reader + switch port so pet windows, context menus,
 * and plugin host capabilities can check or request mode switches without
 * introducing import cycles with `chibi-mode-service.ts`.
 */

type ModeSwitchHandler = (
  modeId: ChibiModeId,
  options?: { readonly silentCloud?: boolean; readonly source?: string },
) => Promise<ChibiModeSnapshot>;

let activeModeSwitchHandler: ModeSwitchHandler | null = null;

export function registerChibiModeSwitcher(handler: ModeSwitchHandler | null): () => void {
  activeModeSwitchHandler = handler;
  return () => {
    if (activeModeSwitchHandler === handler) {
      activeModeSwitchHandler = null;
    }
  };
}

export async function requestChibiModeChange(
  modeId: ChibiModeId,
  options?: { readonly silentCloud?: boolean; readonly source?: string },
): Promise<ChibiModeSnapshot | null> {
  if (!activeModeSwitchHandler) return null;
  return activeModeSwitchHandler(modeId, options);
}

export function getCurrentChibiMode(): ChibiModeId {
  try {
    return getAppStateSnapshot().preferences.activeMode;
  } catch {
    return "normal";
  }
}

export function isChibiPetStillMode(): boolean {
  return CHIBI_MODES[getCurrentChibiMode()].petStill;
}

export function isPluginAlertAllowedByCurrentMode(
  pluginId: string,
  options: PluginAlertGateOptions = {},
): boolean {
  return shouldAllowPluginAlertInMode(getCurrentChibiMode(), pluginId, options);
}
