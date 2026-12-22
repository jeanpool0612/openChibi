/**
 * Pure domain contract for Chibi Desk's 5 desktop modes.
 * Kept completely self-contained and Electron-free so main, renderer,
 * state normalization, and unit tests share a single source of truth.
 */

export const chibiModeIds = ["normal", "focus", "study", "game", "media"] as const;
export type ChibiModeId = (typeof chibiModeIds)[number];
export const defaultChibiMode: ChibiModeId = "normal";

export type ChibiModeCloudIcon =
  | "mode-normal"
  | "mode-focus"
  | "mode-study"
  | "mode-game"
  | "mode-media";

export type ChibiModeTimerPreset = "countdown" | "pomodoro" | null;

/**
 * Plugins that should stay disabled across all modes in Chibi Desk v0.3.0+:
 * - `openpets.calendar-airmail`: unused Google Calendar plugin requiring OAuth keys (Fase 0).
 * - `openpets.water-reminder`: merged into unified `openpets.virtual-pet` v3.0.0 (Fase 2).
 * - `openpets.focus-buddy`: merged into unified `openpets.simple-timer` v3.0.0 (Fase 3).
 */
export const ALWAYS_DISABLED_LEGACY_PLUGINS = [
  "openpets.calendar-airmail",
  "openpets.water-reminder",
  "openpets.focus-buddy",
] as const;

export const UNIFIED_WELLNESS_PLUGIN_ID = "openpets.virtual-pet";
export const UNIFIED_TIMER_PLUGIN_ID = "openpets.simple-timer";
export const ANXIETY_AID_PLUGIN_ID = "openpets.anxiety-aid-tools";
export const FORTUNE_COOKIE_PLUGIN_ID = "openpets.fortune-cookie";
export const REMINDERS_PLUGIN_ID = "openpets.reminders";
export const LAUNCH_BUDDY_PLUGIN_ID = "openpets.launch-buddy";

export interface ChibiModeDefinition {
  readonly id: ChibiModeId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly summary: string;
  readonly cloudIcon: ChibiModeCloudIcon;
  readonly petStill: boolean;
  readonly hidePetOptional: boolean;
  readonly enablePlugins: readonly string[];
  readonly disablePlugins: readonly string[];
  /** `"all"` permits alerts from any enabled plugin; an array restricts transient alerts to those IDs. */
  readonly allowedAlertPlugins: "all" | readonly string[];
  readonly allowNonUrgentAlerts: boolean;
  readonly timerPreset: ChibiModeTimerPreset;
}

export const CHIBI_MODES: Readonly<Record<ChibiModeId, ChibiModeDefinition>> = {
  normal: {
    id: "normal",
    label: "Normal",
    shortLabel: "Normal",
    description: "Todo activado: bienestar, agua, temporizador, galleta diaria y avisos habituales.",
    summary: "Todo activado",
    cloudIcon: "mode-normal",
    petStill: false,
    hidePetOptional: false,
    enablePlugins: [UNIFIED_WELLNESS_PLUGIN_ID, UNIFIED_TIMER_PLUGIN_ID, ANXIETY_AID_PLUGIN_ID],
    disablePlugins: [...ALWAYS_DISABLED_LEGACY_PLUGINS],
    allowedAlertPlugins: "all",
    allowNonUrgentAlerts: true,
    timerPreset: null,
  },
  focus: {
    id: "focus",
    label: "Concentración",
    shortLabel: "Concentración",
    description: "Temporizador y recordatorio de agua activos; sin galleta ni avisos no urgentes.",
    summary: "Temporizador + agua · sin distracciones",
    cloudIcon: "mode-focus",
    petStill: false,
    hidePetOptional: false,
    enablePlugins: [UNIFIED_TIMER_PLUGIN_ID, UNIFIED_WELLNESS_PLUGIN_ID],
    disablePlugins: [FORTUNE_COOKIE_PLUGIN_ID, ...ALWAYS_DISABLED_LEGACY_PLUGINS],
    allowedAlertPlugins: [UNIFIED_TIMER_PLUGIN_ID, UNIFIED_WELLNESS_PLUGIN_ID, ANXIETY_AID_PLUGIN_ID],
    allowNonUrgentAlerts: false,
    timerPreset: "countdown",
  },
  study: {
    id: "study",
    label: "Estudio / Exámenes",
    shortLabel: "Estudio",
    description: "Como Concentración, con descansos Pomodoro activados automáticamente.",
    summary: "Pomodoro + agua · sin distracciones",
    cloudIcon: "mode-study",
    petStill: false,
    hidePetOptional: false,
    enablePlugins: [UNIFIED_TIMER_PLUGIN_ID, UNIFIED_WELLNESS_PLUGIN_ID],
    disablePlugins: [FORTUNE_COOKIE_PLUGIN_ID, ...ALWAYS_DISABLED_LEGACY_PLUGINS],
    allowedAlertPlugins: [UNIFIED_TIMER_PLUGIN_ID, UNIFIED_WELLNESS_PLUGIN_ID, ANXIETY_AID_PLUGIN_ID],
    allowNonUrgentAlerts: false,
    timerPreset: "pomodoro",
  },
  game: {
    id: "game",
    label: "Juego",
    shortLabel: "Juego",
    description: "Chibi se queda quieto y silencia avisos; solo te recuerda beber agua.",
    summary: "Chibi quieto · solo aviso de agua",
    cloudIcon: "mode-game",
    petStill: true,
    hidePetOptional: true,
    enablePlugins: [UNIFIED_WELLNESS_PLUGIN_ID],
    disablePlugins: [
      FORTUNE_COOKIE_PLUGIN_ID,
      REMINDERS_PLUGIN_ID,
      LAUNCH_BUDDY_PLUGIN_ID,
      ...ALWAYS_DISABLED_LEGACY_PLUGINS,
    ],
    allowedAlertPlugins: [UNIFIED_WELLNESS_PLUGIN_ID],
    allowNonUrgentAlerts: false,
    timerPreset: null,
  },
  media: {
    id: "media",
    label: "Series / Pelis",
    shortLabel: "Series",
    description: "Igual que Juego: Chibi quieto y sin interrupciones, solo aviso de agua.",
    summary: "Chibi quieto · solo aviso de agua",
    cloudIcon: "mode-media",
    petStill: true,
    hidePetOptional: true,
    enablePlugins: [UNIFIED_WELLNESS_PLUGIN_ID],
    disablePlugins: [
      FORTUNE_COOKIE_PLUGIN_ID,
      REMINDERS_PLUGIN_ID,
      LAUNCH_BUDDY_PLUGIN_ID,
      ...ALWAYS_DISABLED_LEGACY_PLUGINS,
    ],
    allowedAlertPlugins: [UNIFIED_WELLNESS_PLUGIN_ID],
    allowNonUrgentAlerts: false,
    timerPreset: null,
  },
};

export const CHIBI_MODES_LIST: readonly ChibiModeDefinition[] = chibiModeIds.map((id) => CHIBI_MODES[id]);

export function isChibiModeId(value: unknown): value is ChibiModeId {
  return typeof value === "string" && (chibiModeIds as readonly string[]).includes(value);
}

export function normalizeChibiMode(value: unknown): ChibiModeId {
  return isChibiModeId(value) ? value : defaultChibiMode;
}

export function normalizeModeSavedBooleanMap(value: unknown): Readonly<Record<string, boolean>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const result: Record<string, boolean> = {};
  let count = 0;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof key !== "string" || !key.trim() || key.length > 128) continue;
    if (typeof raw !== "boolean") continue;
    result[key] = raw;
    count++;
    if (count >= 200) break;
  }
  return count > 0 ? result : undefined;
}

export interface ModePluginStateEntry {
  readonly id: string;
  readonly enabled: boolean;
  readonly source?: string;
}

export interface ModePluginChange {
  readonly id: string;
  readonly enabled: boolean;
}

/**
 * Compute exact plugin enable/disable transitions when switching to `targetMode`.
 * - Legacy superseded plugins (`ALWAYS_DISABLED_LEGACY_PLUGINS`) are always disabled.
 * - Returning to `normal` restores any saved user plugin states captured before leaving `normal`.
 * - Restricted modes (`focus`, `study`, `game`, `media`) force their required plugins ON and
 *   distracting plugins OFF without touching team-managed plugins.
 */
export function computeModePluginChanges(
  targetMode: ChibiModeId,
  installedPlugins: readonly ModePluginStateEntry[],
  savedNormalStates?: Readonly<Record<string, boolean>>,
): readonly ModePluginChange[] {
  const definition = CHIBI_MODES[targetMode];
  const alwaysDisabled = new Set<string>(ALWAYS_DISABLED_LEGACY_PLUGINS);
  const enableSet = new Set<string>(definition.enablePlugins);
  const disableSet = new Set<string>(definition.disablePlugins);
  const changes: ModePluginChange[] = [];

  for (const plugin of installedPlugins) {
    if (plugin.source === "team") continue;

    if (alwaysDisabled.has(plugin.id)) {
      if (plugin.enabled) changes.push({ id: plugin.id, enabled: false });
      continue;
    }

    if (targetMode === "normal") {
      const desired = savedNormalStates && Object.prototype.hasOwnProperty.call(savedNormalStates, plugin.id)
        ? savedNormalStates[plugin.id]
        : enableSet.has(plugin.id)
          ? true
          : plugin.enabled;
      if (desired !== plugin.enabled) {
        changes.push({ id: plugin.id, enabled: desired });
      }
      continue;
    }

    if (disableSet.has(plugin.id)) {
      if (plugin.enabled) changes.push({ id: plugin.id, enabled: false });
    } else if (enableSet.has(plugin.id)) {
      if (!plugin.enabled) changes.push({ id: plugin.id, enabled: true });
    }
  }

  return changes;
}

export interface PluginAlertGateOptions {
  readonly pinned?: boolean;
  readonly priority?: "low" | "normal" | "high" | "urgent";
  readonly kind?: "bubble" | "notify" | "toast" | "speak";
}

/**
 * Decide whether a plugin's transient bubble, notification, toast, or speech is
 * allowed under `modeId`.
 */
export function shouldAllowPluginAlertInMode(
  modeId: ChibiModeId,
  pluginId: string,
  options: PluginAlertGateOptions = {},
): boolean {
  const mode = CHIBI_MODES[modeId];
  if (mode.allowedAlertPlugins === "all") return true;

  const allowed = mode.allowedAlertPlugins.includes(pluginId);
  if (allowed) return true;

  // Pinned HUDs stay controlled by plugin enable/disable state, except in quiet
  // game/media modes where non-wellness HUD noise is suppressed.
  if (options.pinned) {
    return !mode.petStill;
  }

  // Urgent alerts from enabled plugins are allowed in focus/study, but never in game/media.
  if (options.priority === "urgent" && !mode.petStill) {
    return true;
  }

  return false;
}

export interface ChibiModeSnapshot {
  readonly activeMode: ChibiModeId;
  readonly hidePetInQuietModes: boolean;
  readonly modes: readonly ChibiModeDefinition[];
}
