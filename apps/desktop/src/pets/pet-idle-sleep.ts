import { debug, info } from "../shared/logger.js";

export const IDLE_SLEEP_OWNER_PLUGIN_ID = "chibi.idle-sleep";
export const IDLE_SLEEP_DISMISS_TOKEN = "chibi:idle-sleep-wake";

const AWAKE_POLL_MS = 5_000;
const SLEEPING_POLL_MS = 1_000;

export function isTimerOrFocusPluginId(pluginId: string | undefined): boolean {
  if (!pluginId) return false;
  return /focus|timer|pomodoro|countdown/i.test(pluginId);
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
 */
export function createIdleSleepController(deps: IdleSleepControllerDeps): IdleSleepController {
  const timers = deps.timers ?? defaultTimers;
  const awakePollMs = deps.awakePollMs ?? AWAKE_POLL_MS;
  const sleepingPollMs = deps.sleepingPollMs ?? SLEEPING_POLL_MS;

  let running = false;
  let sleeping = false;
  let lastObservedIdleSeconds = 0;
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
    lastObservedIdleSeconds = idleSeconds;
    info("pet.default", "idle sleep entered", { idleSeconds, thresholdSeconds });
    deps.onEnterSleep();
    schedulePoll(sleepingPollMs);
  }

  function exitSleep(reason: string, idleSeconds?: number): void {
    if (!sleeping) return;
    sleeping = false;
    lastObservedIdleSeconds = idleSeconds ?? 0;
    info("pet.default", "idle sleep exited", { reason, idleSeconds: lastObservedIdleSeconds });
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
      lastObservedIdleSeconds = idleSeconds;
      if (!blocked && idleSeconds >= thresholdSeconds) {
        enterSleep(idleSeconds, thresholdSeconds);
      }
      return;
    }

    if (blocked) {
      exitSleep("blocked", idleSeconds);
      return;
    }

    // System idle time resets toward 0 as soon as the user moves the mouse or presses a key.
    if (idleSeconds < lastObservedIdleSeconds || idleSeconds < Math.min(thresholdSeconds, 3)) {
      exitSleep("user-activity", idleSeconds);
      return;
    }

    lastObservedIdleSeconds = idleSeconds;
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
