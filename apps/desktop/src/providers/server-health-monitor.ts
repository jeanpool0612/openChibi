import type { PluginPlatformSettings } from "../state/plugin-platform-settings.js";
import { probeProviderEndpointHealth, type ProviderHealthProbeOutcome } from "./provider-health.js";

export type ServerHealthStatus = "unconfigured" | "unknown" | "online" | "offline" | "auth-error";

export interface ServerHealthMonitorSnapshot {
  readonly enabled: boolean;
  readonly intervalMs: number;
  readonly status: ServerHealthStatus;
  readonly label: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly latencyMs?: number;
  readonly message?: string;
  readonly checkedAt?: number;
}

export interface ServerHealthMonitorDeps {
  readonly getSettings: () => PluginPlatformSettings;
  readonly getSecret: (secretRef: string) => Promise<string | undefined>;
  readonly fetchImpl?: typeof fetch;
  readonly intervalMs?: number;
  readonly now?: () => number;
  readonly onCloudAlert?: (kind: "alert" | "success", snapshot: ServerHealthMonitorSnapshot) => void;
  readonly onSnapshotChanged?: (snapshot: ServerHealthMonitorSnapshot) => void;
  readonly timers?: {
    readonly setInterval: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
    readonly clearInterval: (handle: ReturnType<typeof setInterval>) => void;
  };
}

export interface ServerHealthMonitor {
  start(): void;
  stop(): void;
  checkNow(): Promise<ServerHealthMonitorSnapshot>;
  setEnabled(enabled: boolean): void;
  getSnapshot(): ServerHealthMonitorSnapshot;
}

const DEFAULT_POLL_INTERVAL_MS = 120_000;

const defaultTimers = {
  setInterval: (cb: () => void, ms: number) => {
    const handle = setInterval(cb, ms);
    handle.unref?.();
    return handle;
  },
  clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle),
};

function mapOutcomeToStatus(outcome: ProviderHealthProbeOutcome): Exclude<ServerHealthStatus, "unconfigured" | "unknown"> {
  if (outcome.reachable && outcome.state === "ready") return "online";
  if (outcome.state === "missing-secret") return "auth-error";
  return "offline";
}

/**
 * Periodically checks `/health` (and `/models` fallback) for the active AI text
 * provider. Emits a warning cloud (`⚠`) when the server goes offline and a
 * check cloud (`✓`) when it recovers, strictly on state transitions to avoid spam.
 */
export function createServerHealthMonitor(deps: ServerHealthMonitorDeps): ServerHealthMonitor {
  const intervalMs = Math.max(5_000, deps.intervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? defaultTimers;

  let enabled = true;
  let running = false;
  let timerHandle: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<ServerHealthMonitorSnapshot> | null = null;
  let lastNotifiedTargetKey: string | null = null;
  let lastNotifiedHealthy: boolean | null = null;
  let snapshot: ServerHealthMonitorSnapshot = {
    enabled: true,
    intervalMs,
    status: "unknown",
    label: "Strata (IA local)",
  };

  function emitSnapshot(next: ServerHealthMonitorSnapshot): void {
    snapshot = next;
    deps.onSnapshotChanged?.(next);
  }

  function scheduleTimer(): void {
    if (timerHandle) {
      timers.clearInterval(timerHandle);
      timerHandle = null;
    }
    if (!running || !enabled) return;
    timerHandle = timers.setInterval(() => {
      void checkNow();
    }, intervalMs);
  }

  async function runCheck(): Promise<ServerHealthMonitorSnapshot> {
    const settings = deps.getSettings();
    const selectedId = settings.selections.text;
    const profile = selectedId ? settings.profiles[selectedId] : undefined;

    if (!profile || !profile.baseUrl?.trim()) {
      lastNotifiedTargetKey = null;
      lastNotifiedHealthy = null;
      const next: ServerHealthMonitorSnapshot = {
        enabled,
        intervalMs,
        status: "unconfigured",
        label: profile?.label?.trim() || "Strata (IA local)",
        ...(profile?.model?.trim() ? { model: profile.model.trim() } : {}),
        message: "Sin servidor HTTP configurado.",
        checkedAt: now(),
      };
      emitSnapshot(next);
      return next;
    }

    const baseUrl = profile.baseUrl.trim();
    const label = profile.label?.trim() || "Servidor IA";
    const model = profile.model?.trim() || undefined;
    const targetKey = `${profile.id}:${baseUrl}`;
    if (lastNotifiedTargetKey !== targetKey) {
      lastNotifiedTargetKey = targetKey;
      lastNotifiedHealthy = null;
    }

    const secret = profile.secretRef ? await deps.getSecret(profile.secretRef).catch(() => undefined) : undefined;
    const outcome = await probeProviderEndpointHealth(profile, secret, deps.fetchImpl);
    const status = mapOutcomeToStatus(outcome);
    const healthy = status === "online";

    const next: ServerHealthMonitorSnapshot = {
      enabled,
      intervalMs,
      status,
      label,
      ...(model ? { model } : {}),
      baseUrl,
      ...(outcome.latencyMs !== undefined ? { latencyMs: outcome.latencyMs } : {}),
      message: outcome.message,
      checkedAt: now(),
    };
    emitSnapshot(next);

    if (enabled) {
      if (!healthy && lastNotifiedHealthy !== false) {
        lastNotifiedHealthy = false;
        deps.onCloudAlert?.("alert", next);
      } else if (healthy && lastNotifiedHealthy === false) {
        lastNotifiedHealthy = true;
        deps.onCloudAlert?.("success", next);
      } else if (healthy && lastNotifiedHealthy === null) {
        lastNotifiedHealthy = true;
      }
    }

    return next;
  }

  function checkNow(): Promise<ServerHealthMonitorSnapshot> {
    if (inFlight) return inFlight;
    const promise = runCheck().finally(() => {
      if (inFlight === promise) inFlight = null;
    });
    inFlight = promise;
    return promise;
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      scheduleTimer();
      if (enabled) {
        void checkNow();
      }
    },
    stop(): void {
      running = false;
      if (timerHandle) {
        timers.clearInterval(timerHandle);
        timerHandle = null;
      }
    },
    checkNow,
    setEnabled(nextEnabled: boolean): void {
      if (enabled === nextEnabled) return;
      enabled = nextEnabled;
      emitSnapshot({ ...snapshot, enabled });
      scheduleTimer();
      if (enabled && running) {
        void checkNow();
      }
    },
    getSnapshot(): ServerHealthMonitorSnapshot {
      return snapshot;
    },
  };
}
