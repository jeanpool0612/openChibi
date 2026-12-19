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
  // are probed via /health first (fast, zero inference), then /models as fallback.
  if (baseUrl) {
    const normalizedBase = baseUrl.replace(/\/+$/u, "");
    const candidates: string[] = [];
    let lastError: string | undefined;
    try {
      const parsed = new URL(normalizedBase);
      candidates.push(`${parsed.origin}/health`);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    candidates.push(`${normalizedBase}/models`);
    for (const probeUrl of candidates) {
      const startedAt = Date.now();
      try {
        const response = await fetchImpl(probeUrl, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(brainProbeTimeoutMs),
        });
        const latencyMs = Math.max(1, Date.now() - startedAt);
        // Treat 2xx and 401/403 (auth-gated endpoint responding) as reachable.
        if (response.ok || response.status === 401 || response.status === 403) {
          return {
            configured: true,
            label,
            ...(model ? { model } : {}),
            baseUrl,
            connected: true,
            latencyMs,
          };
        }
        lastError = `HTTP ${response.status}`;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }

    return {
      configured: true,
      label,
      ...(model ? { model } : {}),
      baseUrl,
      connected: false,
      ...(lastError ? { error: lastError } : {}),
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
