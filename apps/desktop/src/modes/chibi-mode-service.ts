import {
  applyExternalPetCloud,
  hideDefaultPet,
  isDefaultPetVisible,
  showDefaultPet,
} from "../pets/companion-carriers.js";
import { stopRoamingForPet } from "../pets/pet-roaming-controller.js";
import { getPluginService } from "../plugins/plugin-service.js";
import { debug, info, warn } from "../shared/logger.js";
import {
  notifyCompanionsRefresh,
  notifyDashboardRefresh,
  notifyPluginRecordsRefresh,
  notifyTrayMenuRefresh,
} from "../shared/shell-ui-port.js";
import { getCompanionSnapshot, updateCompanion } from "../state/companions-state.js";
import { updatePreferences } from "../state/preferences-state.js";
import { getAppStateSnapshot } from "../state/state-store.js";
import {
  ALWAYS_DISABLED_LEGACY_PLUGINS,
  CHIBI_MODES,
  CHIBI_MODES_LIST,
  computeModePluginChanges,
  normalizeChibiMode,
  UNIFIED_TIMER_PLUGIN_ID,
  type ChibiModeId,
  type ChibiModeSnapshot,
} from "./chibi-modes-contract.js";
import { registerChibiModeSwitcher } from "./chibi-mode-gate.js";

let petHiddenByQuietMode = false;

export function getChibiModeSnapshot(): ChibiModeSnapshot {
  const prefs = getAppStateSnapshot().preferences;
  return {
    activeMode: prefs.activeMode,
    hidePetInQuietModes: prefs.modeHidePetInQuietModes,
    modes: CHIBI_MODES_LIST,
  };
}

function tryGetPluginService() {
  try {
    return getPluginService();
  } catch {
    return null;
  }
}

function captureCurrentNormalPluginStates(): Record<string, boolean> {
  const pluginService = tryGetPluginService();
  if (!pluginService) return {};
  const alwaysDisabled = new Set<string>(ALWAYS_DISABLED_LEGACY_PLUGINS);
  const saved: Record<string, boolean> = {};
  for (const record of pluginService.stateStore.listRecords()) {
    if (record.source === "team" || alwaysDisabled.has(record.id)) continue;
    saved[record.id] = record.enabled;
  }
  return saved;
}

async function syncModePlugins(
  targetMode: ChibiModeId,
  savedNormalStates?: Readonly<Record<string, boolean>>,
): Promise<number> {
  const pluginService = tryGetPluginService();
  if (!pluginService) return 0;

  const installed = pluginService.stateStore.listRecords().map((record) => ({
    id: record.id,
    enabled: record.enabled,
    source: record.source,
  }));
  const changes = computeModePluginChanges(targetMode, installed, savedNormalStates);
  let applied = 0;

  for (const change of changes) {
    try {
      const result = await pluginService.setEnabled(change.id, change.enabled);
      if (result.ok) {
        applied++;
      } else {
        debug("modes", "plugin toggle skipped", {
          mode: targetMode,
          pluginId: change.id,
          enabled: change.enabled,
          error: result.error,
        });
      }
    } catch (error) {
      warn("modes", "plugin toggle failed", {
        mode: targetMode,
        pluginId: change.id,
        enabled: change.enabled,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const preset = CHIBI_MODES[targetMode].timerPreset;
  if (preset) {
    const timerRecord = pluginService.stateStore.getRecord(UNIFIED_TIMER_PLUGIN_ID);
    if (timerRecord && timerRecord.enabled) {
      try {
        await pluginService.mergeConfig(UNIFIED_TIMER_PLUGIN_ID, { defaultMode: preset });
      } catch (error) {
        debug("modes", "timer preset config merge skipped", {
          mode: targetMode,
          preset,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return applied;
}

function applyPetStillnessAndVisibility(
  targetMode: ChibiModeId,
  hidePetInQuietModes: boolean,
  savedRoaming?: Readonly<Record<string, boolean>>,
): Record<string, boolean> | undefined {
  const def = CHIBI_MODES[targetMode];
  const companions = getCompanionSnapshot().companions;

  if (def.petStill) {
    const nextSaved: Record<string, boolean> = savedRoaming ? { ...savedRoaming } : {};
    for (const companion of companions) {
      if (!Object.prototype.hasOwnProperty.call(nextSaved, companion.id)) {
        nextSaved[companion.id] = companion.roamingEnabled;
      }
      if (companion.roamingEnabled) {
        updateCompanion(companion.id, { roamingEnabled: false });
      }
      stopRoamingForPet(companion.id);
    }

    if (hidePetInQuietModes) {
      if (isDefaultPetVisible()) {
        hideDefaultPet();
        petHiddenByQuietMode = true;
      }
    } else if (petHiddenByQuietMode) {
      petHiddenByQuietMode = false;
      showDefaultPet();
    }

    return Object.keys(nextSaved).length > 0 ? nextSaved : undefined;
  }

  // Leaving a pet-still mode: restore roaming & visibility if mode hid Chibi.
  if (savedRoaming) {
    for (const companion of companions) {
      const prior = savedRoaming[companion.id];
      if (typeof prior === "boolean" && companion.roamingEnabled !== prior) {
        updateCompanion(companion.id, { roamingEnabled: prior });
      }
    }
  }
  if (petHiddenByQuietMode) {
    petHiddenByQuietMode = false;
    showDefaultPet();
  }
  return undefined;
}

export async function setChibiMode(
  rawModeId: ChibiModeId,
  options: { readonly silentCloud?: boolean; readonly source?: string } = {},
): Promise<ChibiModeSnapshot> {
  const modeId = normalizeChibiMode(rawModeId);
  const currentPrefs = getAppStateSnapshot().preferences;
  const previousMode = currentPrefs.activeMode;

  let savedPluginStates = currentPrefs.modeSavedPluginStates;
  if (previousMode === "normal" && modeId !== "normal" && !savedPluginStates) {
    const captured = captureCurrentNormalPluginStates();
    if (Object.keys(captured).length > 0) {
      savedPluginStates = captured;
    }
  }

  const nextSavedRoaming = applyPetStillnessAndVisibility(
    modeId,
    currentPrefs.modeHidePetInQuietModes,
    currentPrefs.modeSavedRoamingByCompanion,
  );

  updatePreferences({
    activeMode: modeId,
    modeSavedPluginStates: modeId === "normal" ? undefined : savedPluginStates,
    modeSavedRoamingByCompanion: nextSavedRoaming,
  });

  const pluginChanges = await syncModePlugins(modeId, savedPluginStates);

  info("modes", "chibi mode applied", {
    previousMode,
    modeId,
    pluginChanges,
    source: options.source ?? "unknown",
  });

  if (!options.silentCloud) {
    try {
      applyExternalPetCloud(CHIBI_MODES[modeId].cloudIcon, { durationMs: 4_500 });
    } catch (error) {
      debug("modes", "mode cloud skipped", {
        modeId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  notifyCompanionsRefresh();
  notifyPluginRecordsRefresh();
  notifyDashboardRefresh();
  notifyTrayMenuRefresh();

  return getChibiModeSnapshot();
}

export function setChibiModeHidePetInQuietModes(enabled: boolean): ChibiModeSnapshot {
  const currentPrefs = getAppStateSnapshot().preferences;
  const modeId = currentPrefs.activeMode;

  updatePreferences({ modeHidePetInQuietModes: enabled });

  if (CHIBI_MODES[modeId].petStill) {
    applyPetStillnessAndVisibility(modeId, enabled, currentPrefs.modeSavedRoamingByCompanion);
  }

  notifyCompanionsRefresh();
  notifyDashboardRefresh();
  notifyTrayMenuRefresh();

  return getChibiModeSnapshot();
}

/**
 * Enforce persisted mode and disable legacy superseded plugins on startup.
 * Registers the mode switcher port so pet menus can trigger mode changes cleanly.
 */
export async function initializeChibiModesOnStartup(): Promise<void> {
  registerChibiModeSwitcher((modeId, options) => setChibiMode(modeId, options));
  const prefs = getAppStateSnapshot().preferences;
  await setChibiMode(prefs.activeMode, { silentCloud: true, source: "startup" });
}
