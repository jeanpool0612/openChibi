import type {
  ControlCenterIpcSenderEvent,
  ControlCenterPanelSummary,
  ControlCenterPluginErrorNotice,
  ControlCenterServerMonitorSnapshot,
  TypedControlCenterRegisterHandle,
} from "../ipc/control-center-ipc-contract.js";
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
  readonly fetchImpl?: typeof fetch;
}): void {
  options.registerHandle("openpets:get-panel-summary", async () => {
    const activity = options.getActivity();
    const brain = await probeBrainConnection(
      options.getPlatformSettings(),
      options.fetchImpl,
      options.getSecret,
    );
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
}
