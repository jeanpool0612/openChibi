import type {
  ControlCenterIpcSenderEvent,
  ControlCenterPanelSummary,
  TypedControlCenterRegisterHandle,
} from "../ipc/control-center-ipc-contract.js";
import type { OpenPetsActivityState } from "../state/app-state-types.js";
import type { PluginPlatformSettings } from "../state/plugin-platform-settings.js";

const brainProbeTimeoutMs = 2_500;

export async function probeBrainConnection(
  settings: PluginPlatformSettings,
  fetchImpl: typeof fetch = globalThis.fetch,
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

  // Custom / local OpenAI-compatible endpoints (such as Strata at http://192.168.1.50:8080/v1)
  // can be probed quickly via GET /models without queueing an inference turn.
  if (baseUrl) {
    const normalizedBase = baseUrl.replace(/\/+$/, "");
    const probeUrl = `${normalizedBase}/models`;
    const startedAt = Date.now();
    try {
      const response = await fetchImpl(probeUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(brainProbeTimeoutMs),
      });
      const latencyMs = Math.max(1, Date.now() - startedAt);
      // Treat 2xx and 401/403 (auth-gated endpoint responding) as reachable.
      const reachable = response.ok || response.status === 401 || response.status === 403;
      return {
        configured: true,
        label,
        ...(model ? { model } : {}),
        baseUrl,
        connected: reachable,
        latencyMs,
        ...(reachable ? {} : { error: `HTTP ${response.status}` }),
      };
    } catch (error) {
      return {
        configured: true,
        label,
        ...(model ? { model } : {}),
        baseUrl,
        connected: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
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
  readonly fetchImpl?: typeof fetch;
}): void {
  options.registerHandle("openpets:get-panel-summary", async () => {
    const activity = options.getActivity();
    const brain = await probeBrainConnection(options.getPlatformSettings(), options.fetchImpl);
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
    };
  });
}
