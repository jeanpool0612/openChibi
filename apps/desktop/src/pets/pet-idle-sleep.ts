import { debug, info } from "../shared/logger.js";
import { recordPetWindowDiagnostic } from "./pet-window-diagnostics.js";

export const IDLE_SLEEP_OWNER_PLUGIN_ID = "chibi.idle-sleep";
export const IDLE_SLEEP_DISMISS_TOKEN = "chibi:idle-sleep-wake";

const AWAKE_POLL_MS = 5_000;
const SLEEPING_POLL_MS = 1_000;
const WAKE_DROP_MARGIN_SECONDS = 3;
const SLEEP_SETTLE_GRACE_MS = 1_500;

export function isTimerOrFocusPluginId(pluginId: string | undefined): boolean {
  if (!pluginId) return false;
  return /focus|timer|pomodoro|countdown/i.test(pluginId);
}

/**
 * Routine ambient plugins (CPU/RAM telemetry, virtual-pet periodic nudges) fire
 * every few seconds even when nobody is at the computer. They must never wake a
 * sleeping pet or oscillate the sleep blocker.
 */
export function isRoutineBackgroundBubblePluginId(pluginId: string | undefined): boolean {
  if (!pluginId) return false;
  return pluginId === "openpets.system-resources" || pluginId === "openpets.virtual-pet";
}

export interface IdleSleepTimers {
  readonly setInterval: (callback: () => void, ms: number) => ReturnType<typeof setInterval>;
  readonly clearInterval: (handle: ReturnType<typeof setInterval>) => void;
}

export interface IdleSleepControllerDeps {
  /** System-wide idle time in seconds (typically `powerMonitor.getSystemIdleTime()`). */
  readonly getSystemIdleSeconds: () => number;
  /** Configured inactivity threshold in minutes. `0` disables idle sleep ("Never"). */
  readonly getThresholdMinutes: () => number;
  /** Optional test override in seconds (e.g. from env var for packaged smoke verification). */
  readonly getThresholdSecondsOverride?: () => number | null;
  /** True while Focus Buddy, a timer, active assistant turn, chat panel, or pending alert blocks sleep. */
  readonly isBlocked: () => boolean;
  readonly onEnterSleep: () => void;
  readonly onExitSleep: (reason: string) => void;
  readonly timers?: IdleSleepTimers;
  readonly now?: () => number;
  readonly awakePollMs?: number;
  readonly sleepingPollMs?: number;
}

export interface IdleSleepController {
  start(): void;
  stop(): void;
  evaluateNow(): void;
  wake(reason: string): void;
  refreshConfig(): void;
  isSleeping(): boolean;
}

const defaultTimers: IdleSleepTimers = {
  setInterval: (callback, ms) => {
    const handle = setInterval(callback, ms);
    handle.unref?.();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle),
};

/**
 * Coordinates system-idle detection so desktop pets curl up and sleep instead
 * of disappearing when the computer is unused, and wake smoothly on user input
 * or incoming events.
 *
 * Includes wake hysteresis (requires a genuine idle-time drop rather than 1s OS
 * jitter) and a full-threshold re-arm cooldown after waking so Chibi never
 * oscillates between awake and sleeping.
 */
export function createIdleSleepController(deps: IdleSleepControllerDeps): IdleSleepController {
  const timers = deps.timers ?? defaultTimers;
  const now = deps.now ?? (() => Date.now());
  const awakePollMs = deps.awakePollMs ?? AWAKE_POLL_MS;
  const sleepingPollMs = deps.sleepingPollMs ?? SLEEPING_POLL_MS;

  let running = false;
  let sleeping = false;
  let peakIdleSeconds = 0;
  let sleepEnteredAtMs = 0;
  let lastWakeAtMs: number | null = null;
  let lastLoggedBlocked = false;
  let pollHandle: ReturnType<typeof setInterval> | null = null;
  let currentPollMs = 0;

  function resolveThresholdSeconds(): number {
    const minutes = deps.getThresholdMinutes();
    if (!Number.isFinite(minutes) || minutes <= 0) return 0;
    const override = deps.getThresholdSecondsOverride?.();
    if (typeof override === "number" && Number.isFinite(override) && override > 0) {
      return Math.floor(override);
    }
    return Math.round(minutes * 60);
  }

  function schedulePoll(intervalMs: number): void {
    if (!running) return;
    if (pollHandle && currentPollMs === intervalMs) return;
    if (pollHandle) timers.clearInterval(pollHandle);
    currentPollMs = intervalMs;
    pollHandle = timers.setInterval(evaluateNow, intervalMs);
  }

  function enterSleep(idleSeconds: number, thresholdSeconds: number): void {
    if (sleeping) return;
    sleeping = true;
    sleepEnteredAtMs = now();
    peakIdleSeconds = idleSeconds;
    info("pet.default", "idle sleep entered", { idleSeconds, thresholdSeconds });
    recordPetWindowDiagnostic("idle-sleep-enter", { idleSeconds, thresholdSeconds });
    deps.onEnterSleep();
    schedulePoll(sleepingPollMs);
  }

  function exitSleep(reason: string, idleSeconds?: number): void {
    if (!sleeping) return;
    const asleepMs = Math.max(0, now() - sleepEnteredAtMs);
    const prevPeak = peakIdleSeconds;
    sleeping = false;
    peakIdleSeconds = idleSeconds ?? 0;
    lastWakeAtMs = now();
    info("pet.default", "idle sleep exited", {
      reason,
      idleSeconds: peakIdleSeconds,
      peakIdleSeconds: prevPeak,
      asleepMs,
    });
    recordPetWindowDiagnostic("idle-sleep-exit", {
      reason,
      idleSeconds: peakIdleSeconds,
      peakIdleSeconds: prevPeak,
      asleepMs,
    });
    deps.onExitSleep(reason);
    schedulePoll(awakePollMs);
  }

  function evaluateNow(): void {
    if (!running) return;
    const thresholdSeconds = resolveThresholdSeconds();
    if (thresholdSeconds <= 0) {
      if (sleeping) exitSleep("disabled");
      return;
    }

    let idleSeconds = 0;
    try {
      const raw = deps.getSystemIdleSeconds();
      idleSeconds = Number.isFinite(raw) && raw >= 0 ? raw : 0;
    } catch (error: unknown) {
      debug("pet.default", "idle time probe failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const blocked = deps.isBlocked();
    if (!sleeping) {
      if (blocked !== lastLoggedBlocked) {
        lastLoggedBlocked = blocked;
        recordPetWindowDiagnostic("idle-sleep-blocker-changed", { blocked, idleSeconds, thresholdSeconds });
      }
      if (!blocked && idleSeconds >= thresholdSeconds) {
        // After waking for any reason, wait a full inactivity period before sleeping again.
        if (lastWakeAtMs !== null) {
          const elapsedSinceWakeMs = now() - lastWakeAtMs;
          const requiredMs = thresholdSeconds * 1000;
          if (elapsedSinceWakeMs < requiredMs) {
            debug("pet.default", "idle sleep waiting full re-arm cooldown after wake", {
              idleSeconds,
              thresholdSeconds,
              remainingMs: requiredMs - elapsedSinceWakeMs,
            });
            return;
          }
        }
        enterSleep(idleSeconds, thresholdSeconds);
      }
      return;
    }

    if (blocked) {
      exitSleep("blocked", idleSeconds);
      return;
    }

    const asleepMs = now() - sleepEnteredAtMs;
    const definiteUserInput = idleSeconds <= 1;
    const droppedWithMargin = asleepMs >= SLEEP_SETTLE_GRACE_MS
      && (idleSeconds <= 2 || peakIdleSeconds - idleSeconds >= WAKE_DROP_MARGIN_SECONDS);
    if (definiteUserInput || droppedWithMargin) {
      exitSleep("user-activity", idleSeconds);
      return;
    }

    if (idleSeconds > peakIdleSeconds) {
      peakIdleSeconds = idleSeconds;
    }
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      schedulePoll(awakePollMs);
      evaluateNow();
    },
    stop(): void {
      if (!running) return;
      running = false;
      if (pollHandle) {
        timers.clearInterval(pollHandle);
        pollHandle = null;
      }
      currentPollMs = 0;
      if (sleeping) {
        sleeping = false;
        deps.onExitSleep("stopped");
      }
    },
    evaluateNow,
    wake(reason: string): void {
      if (!sleeping) return;
      exitSleep(reason);
    },
    refreshConfig(): void {
      if (!running) return;
      evaluateNow();
    },
    isSleeping(): boolean {
      return sleeping;
    },
  };
}
