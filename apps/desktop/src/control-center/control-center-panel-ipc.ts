import type {
  ControlCenterIpcSenderEvent,
  ControlCenterPanelSummary,
  ControlCenterPanelSystemResources,
  ControlCenterPluginErrorNotice,
  ControlCenterServerMonitorSnapshot,
  TypedControlCenterRegisterHandle,
} from "../ipc/control-center-ipc-contract.js";
import {
  CHIBI_MODES_LIST,
  defaultChibiMode,
  isChibiModeId,
  type ChibiModeId,
  type ChibiModeSnapshot,
} from "../modes/chibi-modes-contract.js";
import { probeProviderEndpointHealth } from "../providers/provider-health.js";
import type { OpenPetsActivityState } from "../state/app-state-types.js";
import type { PluginPlatformSettings } from "../state/plugin-platform-settings.js";

export async function probeBrainConnection(
  settings: PluginPlatformSettings,
  fetchImpl: typeof fetch = globalThis.fetch,
  getSecret?: (secretRef: string) => Promise<string | undefined>,
): Promise<ControlCenterPanelSummary["brain"]> {
  const selectedId = settings.selections.text;
  const profile = selectedId ? settings.profiles[selectedId] : undefined;
  if (!profile) {
    return {
      configured: false,
      label: "Strata (IA local)",
      connected: false,
    };
  }

  const label = profile.label?.trim() || "Strata";
  const model = profile.model?.trim() || undefined;
  const baseUrl = profile.baseUrl?.trim() || undefined;

  if (baseUrl) {
    const secret = profile.secretRef && getSecret
      ? await getSecret(profile.secretRef).catch(() => undefined)
      : undefined;
    const outcome = await probeProviderEndpointHealth(profile, secret, fetchImpl);
    return {
      configured: true,
      label,
      ...(model ? { model } : {}),
      baseUrl,
      connected: outcome.reachable && outcome.state === "ready",
      ...(outcome.latencyMs !== undefined ? { latencyMs: outcome.latencyMs } : {}),
      ...(!outcome.reachable || outcome.state !== "ready" ? { error: outcome.message } : {}),
    };
  }

  return {
    configured: true,
    label,
    ...(model ? { model } : {}),
    connected: Boolean(profile.secretRef),
  };
}

export function installControlCenterPanelIpcHandlers<TEvent extends ControlCenterIpcSenderEvent>(options: {
  readonly registerHandle: TypedControlCenterRegisterHandle<TEvent>;
  readonly getAppVersion: () => string;
  readonly getActivity: () => OpenPetsActivityState;
  readonly getPlatformSettings: () => PluginPlatformSettings;
  readonly getSecret?: (secretRef: string) => Promise<string | undefined>;
  readonly getServerMonitorSnapshot?: () => ControlCenterServerMonitorSnapshot;
  readonly checkServerHealthNow?: () => Promise<ControlCenterServerMonitorSnapshot>;
  readonly setServerHealthMonitorEnabled?: (enabled: boolean) => ControlCenterServerMonitorSnapshot;
  readonly getPluginErrorNotices?: () => readonly ControlCenterPluginErrorNotice[];
  readonly dismissPluginErrorNotice?: (id: string) => readonly ControlCenterPluginErrorNotice[];
  readonly getChibiMode?: () => ChibiModeSnapshot;
  readonly setChibiMode?: (modeId: ChibiModeId) => Promise<ChibiModeSnapshot>;
  readonly setChibiModeOptions?: (options: { readonly hidePetInQuietModes?: boolean }) => ChibiModeSnapshot;
  readonly getSystemResources?: () => Promise<ControlCenterPanelSystemResources | undefined>;
  readonly fetchImpl?: typeof fetch;
}): void {
  options.registerHandle("openpets:get-panel-summary", async () => {
    const activity = options.getActivity();
    const [brain, systemResources] = await Promise.all([
      probeBrainConnection(
        options.getPlatformSettings(),
        options.fetchImpl,
        options.getSecret,
      ),
      options.getSystemResources
        ? options.getSystemResources().catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    return {
      appVersion: options.getAppVersion(),
      activity: {
        messagesSent: activity.messagesSent,
        reactionsSent: activity.reactionsSent,
        reactionCounts: { ...activity.reactionCounts },
        perPetActivityCounts: { ...activity.perPetActivityCounts },
        ...(activity.lastActivityAt !== undefined ? { lastActivityAt: activity.lastActivityAt } : {}),
      },
      brain,
      ...(options.getServerMonitorSnapshot ? { serverMonitor: options.getServerMonitorSnapshot() } : {}),
      ...(options.getPluginErrorNotices ? { pluginErrors: options.getPluginErrorNotices() } : {}),
      ...(systemResources ? { systemResources } : {}),
    };
  });

  options.registerHandle("openpets:check-server-health-now", async () => {
    if (options.checkServerHealthNow) {
      return options.checkServerHealthNow();
    }
    return {
      enabled: false,
      intervalMs: 120_000,
      status: "unknown",
      label: "Strata (IA local)",
    };
  });

  options.registerHandle("openpets:set-server-health-monitor-enabled", (_event, enabled: unknown) => {
    if (typeof enabled !== "boolean") throw new Error("Invalid server health monitor state.");
    if (options.setServerHealthMonitorEnabled) {
      return options.setServerHealthMonitorEnabled(enabled);
    }
    return {
      enabled,
      intervalMs: 120_000,
      status: "unknown",
      label: "Strata (IA local)",
    };
  });

  options.registerHandle("openpets:get-plugin-error-notices", () => {
    return options.getPluginErrorNotices?.() ?? [];
  });

  options.registerHandle("openpets:dismiss-plugin-error-notice", (_event, id: unknown) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("Invalid plugin error notice id.");
    return options.dismissPluginErrorNotice?.(id) ?? [];
  });

  const fallbackModeSnapshot = (): ChibiModeSnapshot => ({
    activeMode: defaultChibiMode,
    hidePetInQuietModes: false,
    modes: CHIBI_MODES_LIST,
  });

  options.registerHandle("openpets:get-chibi-mode", () => {
    return options.getChibiMode?.() ?? fallbackModeSnapshot();
  });

  options.registerHandle("openpets:set-chibi-mode", async (_event, rawModeId: unknown) => {
    if (!isChibiModeId(rawModeId)) throw new Error("Invalid Chibi mode.");
    return options.setChibiMode ? options.setChibiMode(rawModeId) : fallbackModeSnapshot();
  });

  options.registerHandle("openpets:set-chibi-mode-options", (_event, rawOptions: unknown) => {
    if (typeof rawOptions !== "object" || rawOptions === null || Array.isArray(rawOptions)) {
      throw new Error("Invalid Chibi mode options.");
    }
    const patch = rawOptions as { hidePetInQuietModes?: unknown };
    if (patch.hidePetInQuietModes !== undefined && typeof patch.hidePetInQuietModes !== "boolean") {
      throw new Error("Invalid hidePetInQuietModes value.");
    }
    return options.setChibiModeOptions
      ? options.setChibiModeOptions({
          ...(patch.hidePetInQuietModes !== undefined ? { hidePetInQuietModes: patch.hidePetInQuietModes } : {}),
        })
      : fallbackModeSnapshot();
  });
}
