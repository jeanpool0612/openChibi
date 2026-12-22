// Temporizador único (openpets.simple-timer v3.0.0) — Cuenta atrás simple + Pomodoro (trabajo/descanso).
//
// Persiste marcas de tiempo absolutas, las reconcilia al arrancar y serializa
// todas las operaciones para evitar disparos duplicados.

/// <reference types="@open-pets/plugin-sdk" />

export const STORAGE_KEY = "timer";
export const HISTORY_STORAGE_KEY = "pomodoro_history";
export const EXPIRY_SCHEDULE_ID = "simple-timer-expiry";
export const HUD_REFRESH_SCHEDULE_ID = "simple-timer-hud-refresh";
export const SNOOZE_MS = 5 * 60_000;
export const ADD_MINUTES = 5;
export const MAX_DURATION_MS = 24 * 60 * 60_000;
export const MAX_LABEL_LENGTH = 80;
export const PRESET_MINUTES = Object.freeze([1, 5, 15, 25, 30, 60]);
export const LONG_BREAK_MINUTES = 15;

const STORAGE_VERSION = 2;
const DEFAULT_PRESET_MINUTES = 25;
const DEFAULT_POMODORO_WORK_MINUTES = 25;
const DEFAULT_POMODORO_BREAK_MINUTES = 5;
const HUD_REFRESH_MS = 15_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_HISTORY_DAYS = 14;

const COMMAND_IDS = [
  "start-timer",
  "start-pomodoro",
  "start-pomodoro-custom",
  "timer-1",
  "timer-5",
  "timer-15",
  "timer-25",
  "timer-30",
  "timer-60",
  "pause-resume-timer",
  "add-five-minutes",
  "skip-to-break",
  "cancel-timer",
  "snooze-timer",
  "show-timer",
];

const contextStates = new WeakMap();
const activeContexts = new Set();
const presentationHolds = new WeakMap();

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && Number.isFinite(value);
}

function isPositiveInteger(value) {
  return isFiniteInteger(value) && value > 0;
}

function numericInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && Number.isFinite(number) ? number : null;
}

export function cleanLabel(value) {
  const text = typeof value === "string" ? value.trim().replace(/[\r\n]+/g, " ").replace(/\s+/g, " ") : "";
  return (text || "").slice(0, MAX_LABEL_LENGTH).trim() || null;
}

export function durationForValues(values = {}) {
  const customMinutes = numericInteger(values.customMinutes);
  if (customMinutes !== null && customMinutes > 0) {
    if (customMinutes > MAX_DURATION_MS / 60_000) return null;
    return customMinutes * 60_000;
  }

  const preset = numericInteger(values.preset ?? DEFAULT_PRESET_MINUTES);
  if (!PRESET_MINUTES.includes(preset)) return null;
  return preset * 60_000;
}

export function formatRemaining(remainingMs) {
  const totalSeconds = Math.max(0, Math.ceil(Number(remainingMs) / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const paddedMinutes = String(minutes).padStart(2, "0");
  const paddedSeconds = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${paddedMinutes}:${paddedSeconds}` : `${minutes}:${paddedSeconds}`;
}

export function pomodoroBreakMinutesForCycle(completedWorkCount, configuredBreakMinutes = DEFAULT_POMODORO_BREAK_MINUTES) {
  const shortBreak = isPositiveInteger(configuredBreakMinutes) ? configuredBreakMinutes : DEFAULT_POMODORO_BREAK_MINUTES;
  if (completedWorkCount > 0 && completedWorkCount % 4 === 0) {
    return Math.max(shortBreak, LONG_BREAK_MINUTES);
  }
  return shortBreak;
}

export function parseStoredTimer(value) {
  if (!isRecord(value) || (value.version !== 1 && value.version !== STORAGE_VERSION)) return null;
  if (typeof value.timerId !== "string" || value.timerId.length === 0) return null;
  if (!isPositiveInteger(value.startedAt) || !isPositiveInteger(value.durationMs) || value.durationMs > MAX_DURATION_MS) return null;
  if (value.label !== null && value.label !== undefined && typeof value.label !== "string") return null;

  const kind = value.kind === "pomodoro" ? "pomodoro" : "countdown";
  const pomodoroStage = kind === "pomodoro"
    ? (value.pomodoroStage === "break" ? "break" : "work")
    : null;
  const workMinutes = isPositiveInteger(value.workMinutes) ? value.workMinutes : DEFAULT_POMODORO_WORK_MINUTES;
  const breakMinutes = isPositiveInteger(value.breakMinutes) ? value.breakMinutes : DEFAULT_POMODORO_BREAK_MINUTES;
  const completedWorkCount = isFiniteInteger(value.completedWorkCount) && value.completedWorkCount >= 0
    ? value.completedWorkCount
    : 0;

  const common = {
    version: STORAGE_VERSION,
    timerId: value.timerId,
    kind,
    pomodoroStage,
    workMinutes,
    breakMinutes,
    completedWorkCount,
    label: cleanLabel(value.label ?? null),
    startedAt: value.startedAt,
    durationMs: value.durationMs,
  };

  if (value.phase === "running" && isPositiveInteger(value.endsAt) && value.endsAt >= value.startedAt) {
    return { ...common, phase: "running", endsAt: value.endsAt };
  }
  if (value.phase === "paused" && isPositiveInteger(value.remainingMs) && value.remainingMs <= value.durationMs) {
    return { ...common, phase: "paused", remainingMs: value.remainingMs };
  }
  if (
    value.phase === "expired" &&
    isPositiveInteger(value.expiredAt) &&
    value.expiredAt >= value.startedAt &&
    (value.alertShownAt === null || isPositiveInteger(value.alertShownAt))
  ) {
    return { ...common, phase: "expired", expiredAt: value.expiredAt, alertShownAt: value.alertShownAt };
  }
  return null;
}

function localDateKey(ms = Date.now()) {
  const date = new Date(ms);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function cleanHistory(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries = Object.entries(raw)
    .filter(([key, val]) => /^\d{4}-\d{2}-\d{2}$/.test(key) && val && typeof val === "object")
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-MAX_HISTORY_DAYS);
  return Object.fromEntries(entries.map(([key, val]) => [
    key,
    {
      minutes: Number.isFinite(val.minutes) && val.minutes > 0 ? Math.round(val.minutes) : 0,
      sessions: Number.isFinite(val.sessions) && val.sessions > 0 ? Math.floor(val.sessions) : 0,
    },
  ]));
}

async function readHistory(ctx) {
  try {
    return cleanHistory(await ctx.storage.get(HISTORY_STORAGE_KEY));
  } catch {
    return {};
  }
}

async function recordFocusMinutes(ctx, minutes, now = Date.now()) {
  const mins = Math.max(1, Math.round(minutes));
  const history = await readHistory(ctx);
  const key = localDateKey(now);
  const prev = history[key] ?? { minutes: 0, sessions: 0 };
  const next = cleanHistory({
    ...history,
    [key]: { minutes: prev.minutes + mins, sessions: prev.sessions + 1 },
  });
  await ctx.storage.set(HISTORY_STORAGE_KEY, next);
  return next;
}

function newContextState() {
  return {
    generation: 0,
    sequence: 0,
    queue: Promise.resolve(),
    hud: null,
    alert: null,
    commandKey: null,
    stopped: false,
  };
}

function stateFor(ctx) {
  let state = contextStates.get(ctx);
  if (!state) {
    state = newContextState();
    contextStates.set(ctx, state);
    activeContexts.add(ctx);
  }
  return state;
}

function activateContext(ctx) {
  const state = stateFor(ctx);
  state.generation += 1;
  state.queue = Promise.resolve();
  state.hud = null;
  state.alert = null;
  state.commandKey = null;
  state.stopped = false;
  activeContexts.add(ctx);
}

function isCurrent(ctx, token) {
  const state = contextStates.get(ctx);
  return Boolean(state && !state.stopped && state.generation === token);
}

function enqueue(ctx, operation) {
  const state = stateFor(ctx);
  const previous = state.queue;
  const current = previous.catch(() => undefined).then(operation);
  state.queue = current.catch(() => undefined);
  return current;
}

function lifecycle(ctx, operation, expectedToken) {
  const state = contextStates.get(ctx);
  if (!state || state.stopped || (expectedToken !== undefined && state.generation !== expectedToken)) return Promise.resolve();
  return enqueue(ctx, () => {
    const current = stateFor(ctx);
    if (current.stopped || (expectedToken !== undefined && current.generation !== expectedToken)) return undefined;
    const token = ++current.generation;
    return operation(token);
  });
}

function queuedRefresh(ctx, operation, expectedToken) {
  const state = contextStates.get(ctx);
  if (!state || state.stopped || (expectedToken !== undefined && state.generation !== expectedToken)) return Promise.resolve();
  return enqueue(ctx, () => {
    const current = stateFor(ctx);
    if (current.stopped || (expectedToken !== undefined && current.generation !== expectedToken)) return undefined;
    return operation(current.generation);
  });
}

function releasePresentationHold(ctx) {
  const current = presentationHolds.get(ctx);
  presentationHolds.delete(ctx);
  if (current?.handle) {
    void current.handle.release().catch(() => {});
  }
}

function syncPresentationHold(ctx, timer) {
  if (!timer || timer.phase !== "running" || timer.kind !== "pomodoro") {
    releasePresentationHold(ctx);
    return;
  }
  const desired = timer.pomodoroStage === "break" ? "resting" : "focusing";
  if (typeof ctx.pet?.holdState !== "function") return;
  const current = presentationHolds.get(ctx);
  if (current?.handle) {
    current.state = desired;
    void current.handle.update(desired).catch(() => releasePresentationHold(ctx));
    return;
  }
  if (current) {
    current.state = desired;
    return;
  }
  const request = { state: desired, handle: null };
  presentationHolds.set(ctx, request);
  void ctx.pet.holdState(desired).then(async (handle) => {
    if (presentationHolds.get(ctx) !== request) {
      await handle.release().catch(() => {});
      return;
    }
    request.handle = handle;
    if (request.state !== desired) {
      await handle.update(request.state).catch(() => releasePresentationHold(ctx));
    }
  }).catch(() => {
    if (presentationHolds.get(ctx) === request) presentationHolds.delete(ctx);
  });
}

function performAdvisoryAction(ctx, action) {
  if (typeof ctx.pet?.perform !== "function") return;
  void ctx.pet.perform(action, { expiresAt: Date.now() + 10_000 }).catch(() => {});
}

async function readConfig(ctx) {
  try {
    return (await ctx.config.get()) ?? {};
  } catch {
    return {};
  }
}

function resolvedDefaultMode(cfg = {}) {
  return cfg?.defaultMode === "pomodoro" ? "pomodoro" : "countdown";
}

function resolvedPomodoroDefaults(cfg = {}) {
  const work = numericInteger(cfg?.pomodoroWorkMinutes);
  const brk = numericInteger(cfg?.pomodoroBreakMinutes);
  return {
    workMinutes: work && work >= 1 && work <= 180 ? work : DEFAULT_POMODORO_WORK_MINUTES,
    breakMinutes: brk && brk >= 1 && brk <= 60 ? brk : DEFAULT_POMODORO_BREAK_MINUTES,
  };
}

async function readTimer(ctx) {
  return parseStoredTimer(await ctx.storage.get(STORAGE_KEY));
}

function timerDisplayLabel(ctx, timer) {
  if (timer.label) return timer.label;
  if (timer.kind === "pomodoro") {
    return timer.pomodoroStage === "break" ? ctx.t("mode.break") : ctx.t("mode.work");
  }
  return ctx.t("timer.defaultLabel");
}

function remainingMs(timer, now = Date.now()) {
  if (!timer) return 0;
  if (timer.phase === "paused") return timer.remainingMs;
  if (timer.phase === "expired") return 0;
  return Math.max(0, timer.endsAt - now);
}

function progressValue(timer, now = Date.now()) {
  if (!timer || timer.phase === "expired") return 0;
  const remaining = remainingMs(timer, now);
  return Math.max(0, Math.min(100, Math.round((1 - remaining / timer.durationMs) * 100)));
}

function hudSpec(ctx, timer) {
  const label = timerDisplayLabel(ctx, timer);
  const remaining = formatRemaining(remainingMs(timer));
  const paused = timer.phase === "paused";
  const isPomodoroWork = timer.kind === "pomodoro" && timer.pomodoroStage === "work";
  const isPomodoroBreak = timer.kind === "pomodoro" && timer.pomodoroStage === "break";

  const actions = [
    { id: "toggle", label: ctx.t(paused ? "action.resume" : "action.pause"), style: "primary", dismissesBubble: false },
    ...(isPomodoroWork
      ? [{ id: "skip-to-break", label: ctx.t("action.skipToBreak"), dismissesBubble: false }]
      : [{ id: "add-5", label: ctx.t("action.addFive"), dismissesBubble: false }]),
    { id: "cancel", label: ctx.t("action.cancel"), style: "danger" },
  ];

  return {
    hud: {
      items: [{
        icon: "timer",
        value: progressValue(timer),
        label: ctx.t(paused ? "hud.paused" : "hud.running", { label, remaining }),
        tone: paused ? "amber" : isPomodoroBreak ? "green" : "blue",
      }],
    },
    tone: paused ? "warning" : "info",
    sticky: true,
    pin: true,
    priority: "normal",
    actions,
  };
}

async function cancelSchedules(ctx, token) {
  if (!isCurrent(ctx, token)) return;
  await ctx.schedule.cancel(EXPIRY_SCHEDULE_ID);
  if (!isCurrent(ctx, token)) return;
  await ctx.schedule.cancel(HUD_REFRESH_SCHEDULE_ID);
}

async function dismissHud(ctx, token) {
  if (!isCurrent(ctx, token)) return;
  const state = stateFor(ctx);
  const hud = state.hud;
  state.hud = null;
  if (!hud) return;
  try {
    await hud.dismiss();
  } catch {}
}

async function dismissAlert(ctx, token) {
  if (!isCurrent(ctx, token)) return;
  const state = stateFor(ctx);
  const alert = state.alert;
  state.alert = null;
  if (!alert) return;
  try {
    await alert.handle.dismiss();
  } catch {}
}

async function updateHud(ctx, timer, token, { create = true, recreate = false } = {}) {
  if (!isCurrent(ctx, token)) return;
  if (!timer || timer.phase === "expired") {
    await dismissHud(ctx, token);
    return;
  }
  const state = stateFor(ctx);
  const hud = state.hud;
  const spec = hudSpec(ctx, timer);
  if (hud && recreate) {
    state.hud = null;
    try { await hud.dismiss(); } catch {}
    if (!isCurrent(ctx, token)) return;
  } else if (hud) {
    try {
      await hud.update(spec);
      return;
    } catch {
      state.hud = null;
    }
  }
  if (!create || !isCurrent(ctx, token)) return;
  let nextHud;
  try {
    nextHud = await ctx.ui.bubble(spec);
  } catch {
    return;
  }
  if (!isCurrent(ctx, token)) {
    try { await nextHud.dismiss(); } catch {}
    return;
  }
  state.hud = nextHud;
  nextHud.onAction((actionId) => {
    if (actionId === "toggle") return togglePause(ctx);
    if (actionId === "add-5") return addFiveMinutes(ctx);
    if (actionId === "skip-to-break") return skipToBreak(ctx);
    if (actionId === "cancel") return cancelTimer(ctx);
  });
  nextHud.onDismiss(() => {
    if (state.hud?.id === nextHud.id) state.hud = null;
  });
}

async function scheduleRunningTimer(ctx, timer, token) {
  if (!isCurrent(ctx, token) || timer.phase !== "running") return;
  await cancelSchedules(ctx, token);
  if (!isCurrent(ctx, token)) return;
  await ctx.schedule.at(EXPIRY_SCHEDULE_ID, new Date(timer.endsAt).toISOString(), () =>
    lifecycle(ctx, (nextToken) => handleExpiry(ctx, timer.timerId, nextToken), token),
  );
  if (!isCurrent(ctx, token)) return;
  await scheduleNextHudRefresh(ctx, timer, token);
}

async function scheduleNextHudRefresh(ctx, timer, token) {
  if (!isCurrent(ctx, token) || timer.phase !== "running") return;
  const remaining = timer.endsAt - Date.now();
  if (remaining <= 1_000) return;
  const delay = Math.min(HUD_REFRESH_MS, Math.max(1_000, remaining - 500));
  await ctx.schedule.once(HUD_REFRESH_SCHEDULE_ID, delay, () =>
    queuedRefresh(ctx, (activeToken) => refreshRunningDisplay(ctx, timer.timerId, activeToken), token),
  );
}

async function refreshRunningDisplay(ctx, expectedTimerId, token) {
  if (!isCurrent(ctx, token)) return;
  const timer = await readTimer(ctx);
  if (!isCurrent(ctx, token) || !timer || timer.timerId !== expectedTimerId || timer.phase !== "running") return;
  if (timer.endsAt <= Date.now()) {
    await handleExpiry(ctx, expectedTimerId, token);
    return;
  }
  await updateStatus(ctx, timer, token);
  await updateHud(ctx, timer, token, { create: false });
  await scheduleNextHudRefresh(ctx, timer, token);
}

function formatShortWeekday(ctx, date) {
  try {
    return new Intl.DateTimeFormat(ctx.locale || "es", { weekday: "short" }).format(date).slice(0, 12);
  } catch {
    return ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"][date.getDay()];
  }
}

async function syncOverview(ctx, timer, token) {
  if (!isCurrent(ctx, token) || !ctx.ui?.overview?.set) return;
  const cfg = await readConfig(ctx);
  const defaultMode = resolvedDefaultMode(cfg);
  const pomoDefaults = resolvedPomodoroDefaults(cfg);
  const history = await readHistory(ctx);
  const now = Date.now();
  const todayKey = localDateKey(now);
  const todayStats = history[todayKey] ?? { minutes: 0, sessions: 0 };

  const blocks = [];
  if (timer && (timer.phase === "running" || timer.phase === "paused")) {
    const paused = timer.phase === "paused";
    const label = timerDisplayLabel(ctx, timer);
    const remaining = formatRemaining(remainingMs(timer, now));
    blocks.push({
      type: "notice",
      tone: paused ? "warning" : "info",
      title: ctx.t(paused ? "overview.pausedTitle" : "overview.activeTitle", { label }),
      text: ctx.t("overview.remainingText", { remaining }),
      actions: [
        { id: "toggle", label: ctx.t(paused ? "action.resume" : "action.pause"), style: "primary" },
        ...(timer.kind === "pomodoro" && timer.pomodoroStage === "work"
          ? [{ id: "skip-to-break", label: ctx.t("action.skipToBreak") }]
          : [{ id: "add-5", label: ctx.t("action.addFive") }]),
        { id: "cancel", label: ctx.t("action.cancel"), style: "danger" },
      ],
    });
  } else {
    const startPomoItem = {
      id: "start-pomodoro",
      label: ctx.t("overview.action.startPomodoro", { work: pomoDefaults.workMinutes, break: pomoDefaults.breakMinutes }),
      style: defaultMode === "pomodoro" ? "primary" : "default",
    };
    const start25Item = {
      id: "countdown-25",
      label: ctx.t("overview.action.startCountdown25"),
      style: defaultMode === "countdown" ? "primary" : "default",
    };
    blocks.push({
      type: "actions",
      items: defaultMode === "pomodoro"
        ? [
            startPomoItem,
            { id: "countdown-1", label: ctx.t("overview.action.startCountdown1") },
            { id: "countdown-5", label: ctx.t("overview.action.startCountdown5") },
            start25Item,
          ]
        : [
            start25Item,
            startPomoItem,
            { id: "countdown-5", label: ctx.t("overview.action.startCountdown5") },
            { id: "countdown-1", label: ctx.t("overview.action.startCountdown1") },
          ],
    });
  }

  blocks.push({
    type: "metrics",
    items: [
      {
        label: ctx.t("overview.metric.defaultMode"),
        value: ctx.t(defaultMode === "pomodoro" ? "config.defaultMode.pomodoro" : "config.defaultMode.countdown"),
        tone: "info",
      },
      {
        label: ctx.t("overview.metric.todayMinutes"),
        value: ctx.t("overview.minutesValue", { minutes: todayStats.minutes }),
      },
      {
        label: ctx.t("overview.metric.todaySessions"),
        value: String(todayStats.sessions),
      },
      ...(timer?.kind === "pomodoro"
        ? [{ label: ctx.t("overview.metric.cycle"), value: `#${(timer.completedWorkCount ?? 0) + 1}` }]
        : []),
    ],
  });

  const weekBars = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const dayDate = new Date(now - offset * DAY_MS);
    const key = localDateKey(dayDate.getTime());
    weekBars.push({
      label: offset === 0 ? ctx.t("overview.todayLabel") : formatShortWeekday(ctx, dayDate),
      value: history[key]?.minutes ?? 0,
      highlight: offset === 0,
    });
  }
  blocks.push({
    type: "bars",
    title: ctx.t("overview.weeklyTitle"),
    unit: ctx.t("overview.unitMinutes"),
    items: weekBars,
  });

  try {
    await ctx.ui.overview.set({ updatedAt: now, blocks });
  } catch {}
}

function buildCommands(ctx, timer) {
  const icon = ctx.assets.icon("timer");
  const startCountdownForm = {
    id: "start-timer",
    title: timer ? "$t:command.startNew.title" : "$t:command.start.title",
    description: "$t:command.start.description",
    icon,
    form: {
      submitLabel: "$t:command.start.submit",
      fields: [
        {
          id: "preset",
          type: "select",
          label: "$t:form.preset.label",
          default: String(DEFAULT_PRESET_MINUTES),
          options: PRESET_MINUTES.map((minutes) => ({
            value: String(minutes),
            label: `$t:form.preset.${minutes}`,
          })),
        },
        {
          id: "customMinutes",
          type: "number",
          label: "$t:form.customMinutes.label",
          min: 0,
          max: MAX_DURATION_MS / 60_000,
          default: 0,
        },
        {
          id: "label",
          type: "text",
          label: "$t:form.label.label",
          maxLength: MAX_LABEL_LENGTH,
        },
      ],
    },
    handler: (values) => startTimerFromForm(ctx, values),
  };

  const startPomodoroCommand = {
    id: "start-pomodoro",
    title: "$t:command.startPomodoro.title",
    description: "$t:command.startPomodoro.description",
    icon,
    handler: () => startPomodoro(ctx),
  };

  const startPomodoroCustomCommand = {
    id: "start-pomodoro-custom",
    title: "$t:command.startPomodoroCustom.title",
    description: "$t:command.startPomodoroCustom.description",
    icon,
    form: {
      submitLabel: "$t:command.startPomodoroCustom.submit",
      fields: [
        { id: "workMinutes", type: "number", label: "$t:form.workMinutes.label", min: 1, max: 180, default: DEFAULT_POMODORO_WORK_MINUTES },
        { id: "breakMinutes", type: "number", label: "$t:form.breakMinutes.label", min: 1, max: 60, default: DEFAULT_POMODORO_BREAK_MINUTES },
        { id: "label", type: "text", label: "$t:form.label.label", maxLength: MAX_LABEL_LENGTH },
      ],
    },
    handler: (values) => startPomodoroFromForm(ctx, values),
  };

  if (!timer) {
    return [
      startPomodoroCommand,
      startCountdownForm,
      startPomodoroCustomCommand,
      ...PRESET_MINUTES.map((minutes) => ({
        id: `timer-${minutes}`,
        title: `$t:command.preset${minutes}.title`,
        description: `$t:command.preset${minutes}.description`,
        icon,
        handler: () => startCountdown(ctx, minutes * 60_000, null),
      })),
    ];
  }

  if (timer.phase === "expired") {
    return [
      {
        id: "snooze-timer",
        title: "$t:command.snooze.title",
        description: "$t:command.snooze.description",
        icon,
        placement: "top",
        priority: 2,
        handler: () => snoozeTimer(ctx),
      },
      {
        id: "cancel-timer",
        title: "$t:command.dismiss.title",
        description: "$t:command.dismiss.description",
        icon,
        placement: "top",
        priority: 1,
        handler: () => cancelTimer(ctx),
      },
      startPomodoroCommand,
      startCountdownForm,
    ];
  }

  const paused = timer.phase === "paused";
  return [
    {
      id: "pause-resume-timer",
      title: paused ? "$t:command.resume.title" : "$t:command.pause.title",
      description: paused ? "$t:command.resume.description" : "$t:command.pause.description",
      icon,
      placement: "top",
      priority: 3,
      handler: () => togglePause(ctx),
    },
    ...(timer.kind === "pomodoro" && timer.pomodoroStage === "work"
      ? [{
          id: "skip-to-break",
          title: "$t:command.skipToBreak.title",
          description: "$t:command.skipToBreak.description",
          icon,
          placement: "top",
          priority: 2,
          handler: () => skipToBreak(ctx),
        }]
      : [{
          id: "add-five-minutes",
          title: "$t:command.addFive.title",
          description: "$t:command.addFive.description",
          icon,
          placement: "top",
          priority: 2,
          handler: () => addFiveMinutes(ctx),
        }]),
    {
      id: "cancel-timer",
      title: "$t:command.cancel.title",
      description: "$t:command.cancel.description",
      icon,
      placement: "top",
      priority: 1,
      handler: () => cancelTimer(ctx),
    },
    {
      id: "show-timer",
      title: "$t:command.show.title",
      description: "$t:command.show.description",
      icon,
      handler: () => showTimer(ctx),
    },
    startPomodoroCommand,
    startCountdownForm,
  ];
}

async function syncCommands(ctx, timer, token) {
  if (!isCurrent(ctx, token)) return;
  const commands = buildCommands(ctx, timer);
  const commandKey = commands.map((command) => `${command.id}=${command.title}`).join("|");
  const state = stateFor(ctx);
  if (state.commandKey === commandKey) return;

  const wanted = new Set(commands.map((command) => command.id));
  for (const commandId of COMMAND_IDS) {
    if (!wanted.has(commandId)) {
      try { await ctx.commands.unregister(commandId); } catch {}
    }
  }
  for (const { handler, ...command } of commands) {
    if (!isCurrent(ctx, token)) return;
    await ctx.commands.register(command, handler);
  }
  state.commandKey = commandKey;
}

async function updateStatus(ctx, timer, token) {
  if (!isCurrent(ctx, token)) return;
  await syncCommands(ctx, timer, token);
  if (!isCurrent(ctx, token)) return;
  const cfg = await readConfig(ctx);
  if (!timer) {
    const modeLabel = ctx.t(resolvedDefaultMode(cfg) === "pomodoro" ? "config.defaultMode.pomodoro" : "config.defaultMode.countdown");
    await ctx.status.set({ text: ctx.t("status.ready", { mode: modeLabel }), tone: "info" });
    await syncOverview(ctx, null, token);
    return;
  }
  const label = timerDisplayLabel(ctx, timer);
  if (timer.phase === "expired") {
    await ctx.status.set({ text: ctx.t("status.expired", { label }), tone: "warning" });
    await syncOverview(ctx, timer, token);
    return;
  }
  const remaining = formatRemaining(remainingMs(timer));
  const key = timer.phase === "paused" ? "status.paused" : "status.running";
  await ctx.status.set({ text: ctx.t(key, { label, remaining }), tone: timer.phase === "paused" ? "warning" : "info" });
  await syncOverview(ctx, timer, token);
}

async function saveTimer(ctx, timer, token) {
  if (!isCurrent(ctx, token)) return false;
  if (timer) await ctx.storage.set(STORAGE_KEY, timer);
  else await ctx.storage.delete(STORAGE_KEY);
  if (!isCurrent(ctx, token)) return false;
  syncPresentationHold(ctx, timer);
  await updateStatus(ctx, timer, token);
  return true;
}

async function playExpirySound(ctx, cfg) {
  if (cfg.soundEnabled === false) return;
  const sound = cfg.customSound || "alert";
  try {
    await ctx.audio.play(sound, { volume: 0.85 });
  } catch {
    try {
      await ctx.audio.play("chime", { volume: 0.85 });
    } catch {}
  }
}

async function sendOsNotification(ctx, cfg, body) {
  if (cfg.osNotification === false) return;
  try {
    await ctx.notify.notify({
      title: ctx.t("notify.title"),
      body,
      sound: cfg.soundEnabled !== false,
    });
  } catch {}
}

async function handleExpiry(ctx, expectedTimerId, token) {
  if (!isCurrent(ctx, token)) return;
  const timer = await readTimer(ctx);
  if (!isCurrent(ctx, token) || !timer || timer.timerId !== expectedTimerId) return;
  if (timer.phase === "expired" && timer.alertShownAt !== null) return;

  await cancelSchedules(ctx, token);
  await dismissHud(ctx, token);
  releasePresentationHold(ctx);

  const now = Date.now();
  const cfg = await readConfig(ctx);
  const state = stateFor(ctx);
  const label = timerDisplayLabel(ctx, timer);

  if (timer.kind === "pomodoro" && timer.pomodoroStage === "work") {
    const completedWorkCount = (timer.completedWorkCount ?? 0) + 1;
    const elapsedMinutes = Math.max(1, Math.round(timer.durationMs / 60_000));
    await recordFocusMinutes(ctx, elapsedMinutes, now);

    const nextBreakMinutes = pomodoroBreakMinutesForCycle(completedWorkCount, timer.breakMinutes);
    const expired = {
      ...timer,
      completedWorkCount,
      phase: "expired",
      expiredAt: now,
      alertShownAt: null,
    };
    await saveTimer(ctx, expired, token);
    await playExpirySound(ctx, cfg);
    await sendOsNotification(ctx, cfg, ctx.t("notify.pomodoroWorkBody", { breakMinutes: nextBreakMinutes }));
    performAdvisoryAction(ctx, "celebrate");

    try {
      const handle = await ctx.ui.alert({
        title: ctx.t("alert.pomodoroWorkDone.title"),
        text: ctx.t("alert.pomodoroWorkDone.text", { cycle: completedWorkCount, breakMinutes: nextBreakMinutes }),
        tone: "success",
        priority: "urgent",
        sticky: true,
        actions: [
          { id: "start-break", label: ctx.t("action.startBreak", { minutes: nextBreakMinutes }), style: "primary" },
          { id: "skip-break", label: ctx.t("action.skipBreak") },
        ],
      });
      state.alert = { timerId: timer.timerId, handle };
      handle.onAction((actionId) => {
        if (actionId === "start-break") {
          return startPomodoroStage(ctx, "break", {
            workMinutes: timer.workMinutes,
            breakMinutes: timer.breakMinutes,
            durationMinutes: nextBreakMinutes,
            completedWorkCount,
            label: timer.label,
          });
        }
        if (actionId === "skip-break") {
          return cancelTimer(ctx);
        }
      });
      handle.onDismiss(() => {
        if (state.alert?.handle.id === handle.id) state.alert = null;
      });
      await saveTimer(ctx, { ...expired, alertShownAt: now }, token);
    } catch {
      try {
        await ctx.pet.speak(ctx.t("alert.pomodoroWorkDone.text", { cycle: completedWorkCount, breakMinutes: nextBreakMinutes }));
        await saveTimer(ctx, { ...expired, alertShownAt: now }, token);
      } catch {}
    }
    return;
  }

  if (timer.kind === "pomodoro" && timer.pomodoroStage === "break") {
    const expired = {
      ...timer,
      phase: "expired",
      expiredAt: now,
      alertShownAt: null,
    };
    await saveTimer(ctx, expired, token);
    await playExpirySound(ctx, cfg);
    await sendOsNotification(ctx, cfg, ctx.t("notify.pomodoroBreakBody"));
    performAdvisoryAction(ctx, "acknowledge");

    try {
      const handle = await ctx.ui.alert({
        title: ctx.t("alert.pomodoroBreakDone.title"),
        text: ctx.t("alert.pomodoroBreakDone.text", { workMinutes: timer.workMinutes }),
        tone: "info",
        priority: "urgent",
        sticky: true,
        actions: [
          { id: "start-work", label: ctx.t("action.startNextWork", { minutes: timer.workMinutes }), style: "primary" },
          { id: "done", label: ctx.t("action.done") },
        ],
      });
      state.alert = { timerId: timer.timerId, handle };
      handle.onAction((actionId) => {
        if (actionId === "start-work") {
          return startPomodoroStage(ctx, "work", {
            workMinutes: timer.workMinutes,
            breakMinutes: timer.breakMinutes,
            durationMinutes: timer.workMinutes,
            completedWorkCount: timer.completedWorkCount,
            label: timer.label,
          });
        }
        return cancelTimer(ctx, { speakBreakOver: true });
      });
      handle.onDismiss(() => {
        if (state.alert?.handle.id === handle.id) state.alert = null;
      });
      await saveTimer(ctx, { ...expired, alertShownAt: now }, token);
    } catch {
      try {
        await ctx.pet.speak(ctx.t("speech.breakOver"));
        await saveTimer(ctx, { ...expired, alertShownAt: now }, token);
      } catch {}
    }
    return;
  }

  // Simple countdown expiry
  const expired = {
    ...timer,
    phase: "expired",
    expiredAt: now,
    alertShownAt: null,
  };
  await saveTimer(ctx, expired, token);
  await playExpirySound(ctx, cfg);
  await sendOsNotification(ctx, cfg, ctx.t("notify.body", { label }));
  performAdvisoryAction(ctx, "celebrate");

  try {
    const handle = await ctx.ui.alert({
      title: ctx.t("alert.title"),
      text: ctx.t("alert.text", { label }),
      tone: "warning",
      priority: "urgent",
      sticky: true,
      actions: [
        { id: "snooze", label: ctx.t("action.snooze"), style: "primary" },
        { id: "dismiss", label: ctx.t("action.dismiss") },
      ],
    });
    state.alert = { timerId: timer.timerId, handle };
    handle.onAction((actionId) => {
      if (actionId === "snooze") return snoozeTimer(ctx);
      if (actionId === "dismiss") return cancelTimer(ctx);
    });
    handle.onDismiss(() => {
      if (state.alert?.handle.id === handle.id) state.alert = null;
    });
    await saveTimer(ctx, { ...expired, alertShownAt: now }, token);
  } catch {
    try {
      await ctx.pet.speak(ctx.t("alert.text", { label }));
      await saveTimer(ctx, { ...expired, alertShownAt: now }, token);
    } catch {}
  }
}

export async function startCountdown(ctx, durationMs, label = null) {
  return lifecycle(ctx, async (token) => {
    if (!isPositiveInteger(durationMs) || durationMs > MAX_DURATION_MS) {
      try { await ctx.pet.speak(ctx.t("speech.invalidDuration")); } catch {}
      return null;
    }
    await dismissAlert(ctx, token);
    const now = Date.now();
    const state = stateFor(ctx);
    const timer = {
      version: STORAGE_VERSION,
      timerId: `timer-${now}-${++state.sequence}`,
      kind: "countdown",
      pomodoroStage: null,
      workMinutes: DEFAULT_POMODORO_WORK_MINUTES,
      breakMinutes: DEFAULT_POMODORO_BREAK_MINUTES,
      completedWorkCount: 0,
      label: cleanLabel(label),
      startedAt: now,
      durationMs,
      phase: "running",
      endsAt: now + durationMs,
    };
    await saveTimer(ctx, timer, token);
    await updateHud(ctx, timer, token, { create: true, recreate: true });
    await scheduleRunningTimer(ctx, timer, token);
    return timer;
  });
}

async function startTimerFromForm(ctx, values = {}) {
  const durationMs = durationForValues(values);
  if (!durationMs) {
    try { await ctx.pet.speak(ctx.t("speech.invalidDuration")); } catch {}
    return null;
  }
  return startCountdown(ctx, durationMs, values.label ?? null);
}

export async function startPomodoroStage(ctx, stage, opts = {}) {
  return lifecycle(ctx, async (token) => {
    const cfg = await readConfig(ctx);
    const defaults = resolvedPomodoroDefaults(cfg);
    const workMinutes = isPositiveInteger(opts.workMinutes) ? opts.workMinutes : defaults.workMinutes;
    const breakMinutes = isPositiveInteger(opts.breakMinutes) ? opts.breakMinutes : defaults.breakMinutes;
    const durationMinutes = isPositiveInteger(opts.durationMinutes)
      ? opts.durationMinutes
      : stage === "break"
        ? pomodoroBreakMinutesForCycle(opts.completedWorkCount ?? 0, breakMinutes)
        : workMinutes;
    const durationMs = durationMinutes * 60_000;
    if (durationMs > MAX_DURATION_MS) return null;

    await dismissAlert(ctx, token);
    const now = Date.now();
    const state = stateFor(ctx);
    const timer = {
      version: STORAGE_VERSION,
      timerId: `pomo-${now}-${++state.sequence}`,
      kind: "pomodoro",
      pomodoroStage: stage === "break" ? "break" : "work",
      workMinutes,
      breakMinutes,
      completedWorkCount: isFiniteInteger(opts.completedWorkCount) && opts.completedWorkCount >= 0 ? opts.completedWorkCount : 0,
      label: cleanLabel(opts.label ?? null),
      startedAt: now,
      durationMs,
      phase: "running",
      endsAt: now + durationMs,
    };
    await saveTimer(ctx, timer, token);
    await updateHud(ctx, timer, token, { create: true, recreate: true });
    await scheduleRunningTimer(ctx, timer, token);
    return timer;
  });
}

export async function startPomodoro(ctx, opts = {}) {
  return startPomodoroStage(ctx, "work", opts);
}

async function startPomodoroFromForm(ctx, values = {}) {
  const workMinutes = numericInteger(values.workMinutes);
  const breakMinutes = numericInteger(values.breakMinutes);
  if (!workMinutes || workMinutes < 1 || workMinutes > 180 || !breakMinutes || breakMinutes < 1 || breakMinutes > 60) {
    try { await ctx.pet.speak(ctx.t("speech.invalidDuration")); } catch {}
    return null;
  }
  return startPomodoro(ctx, { workMinutes, breakMinutes, label: values.label ?? null });
}

export async function skipToBreak(ctx) {
  return lifecycle(ctx, async (token) => {
    const timer = await readTimer(ctx);
    if (!timer || timer.kind !== "pomodoro" || timer.pomodoroStage !== "work") return null;
    const completedWorkCount = (timer.completedWorkCount ?? 0) + 1;
    const elapsedMs = Math.max(0, timer.durationMs - remainingMs(timer));
    if (elapsedMs >= 60_000) {
      await recordFocusMinutes(ctx, Math.round(elapsedMs / 60_000));
    }
    const nextBreakMinutes = pomodoroBreakMinutesForCycle(completedWorkCount, timer.breakMinutes);
    const now = Date.now();
    const state = stateFor(ctx);
    const nextTimer = {
      ...timer,
      timerId: `pomo-${now}-${++state.sequence}`,
      pomodoroStage: "break",
      completedWorkCount,
      startedAt: now,
      durationMs: nextBreakMinutes * 60_000,
      phase: "running",
      endsAt: now + nextBreakMinutes * 60_000,
    };
    await dismissAlert(ctx, token);
    await saveTimer(ctx, nextTimer, token);
    await updateHud(ctx, nextTimer, token, { create: true, recreate: true });
    await scheduleRunningTimer(ctx, nextTimer, token);
    return nextTimer;
  });
}

export async function togglePause(ctx) {
  return lifecycle(ctx, async (token) => {
    const timer = await readTimer(ctx);
    if (!timer || timer.phase === "expired") return null;
    const now = Date.now();
    if (timer.phase === "running") {
      const left = Math.max(1_000, timer.endsAt - now);
      await cancelSchedules(ctx, token);
      const paused = {
        ...timer,
        phase: "paused",
        remainingMs: Math.min(timer.durationMs, left),
      };
      delete paused.endsAt;
      await saveTimer(ctx, paused, token);
      await updateHud(ctx, paused, token, { create: true });
      return paused;
    }
    const resumed = {
      ...timer,
      phase: "running",
      endsAt: now + timer.remainingMs,
    };
    delete resumed.remainingMs;
    await saveTimer(ctx, resumed, token);
    await updateHud(ctx, resumed, token, { create: true });
    await scheduleRunningTimer(ctx, resumed, token);
    return resumed;
  });
}

export async function addFiveMinutes(ctx) {
  return lifecycle(ctx, async (token) => {
    const timer = await readTimer(ctx);
    if (!timer || timer.phase === "expired") return null;
    const addMs = ADD_MINUTES * 60_000;
    const nextDuration = Math.min(MAX_DURATION_MS, timer.durationMs + addMs);
    if (nextDuration === timer.durationMs) {
      try { await ctx.pet.speak(ctx.t("speech.maxDuration")); } catch {}
      return timer;
    }
    const delta = nextDuration - timer.durationMs;
    const updated = timer.phase === "paused"
      ? { ...timer, durationMs: nextDuration, remainingMs: Math.min(nextDuration, timer.remainingMs + delta) }
      : { ...timer, durationMs: nextDuration, endsAt: timer.endsAt + delta };
    await saveTimer(ctx, updated, token);
    await updateHud(ctx, updated, token, { create: true });
    if (updated.phase === "running") {
      await scheduleRunningTimer(ctx, updated, token);
    }
    return updated;
  });
}

export async function snoozeTimer(ctx) {
  return lifecycle(ctx, async (token) => {
    const timer = await readTimer(ctx);
    if (!timer) return null;
    await dismissAlert(ctx, token);
    const now = Date.now();
    const snoozed = {
      ...timer,
      kind: "countdown",
      pomodoroStage: null,
      startedAt: now,
      durationMs: SNOOZE_MS,
      phase: "running",
      endsAt: now + SNOOZE_MS,
    };
    delete snoozed.expiredAt;
    delete snoozed.alertShownAt;
    await saveTimer(ctx, snoozed, token);
    await updateHud(ctx, snoozed, token, { create: true, recreate: true });
    await scheduleRunningTimer(ctx, snoozed, token);
    return snoozed;
  });
}

export async function cancelTimer(ctx, { speakBreakOver = false } = {}) {
  return lifecycle(ctx, async (token) => {
    await cancelSchedules(ctx, token);
    await dismissHud(ctx, token);
    await dismissAlert(ctx, token);
    releasePresentationHold(ctx);
    await saveTimer(ctx, null, token);
    if (speakBreakOver) {
      try { await ctx.pet.speak(ctx.t("speech.breakOver")); } catch {}
    }
    return null;
  });
}

export async function showTimer(ctx) {
  return lifecycle(ctx, async (token) => {
    const timer = await readTimer(ctx);
    if (!timer) {
      try { await ctx.pet.speak(ctx.t("speech.none")); } catch {}
      return null;
    }
    if (timer.phase === "expired") {
      try { await ctx.pet.speak(ctx.t("speech.expired", { label: timerDisplayLabel(ctx, timer) })); } catch {}
      return timer;
    }
    await updateHud(ctx, timer, token, { create: true, recreate: true });
    return timer;
  });
}

async function reconcileStartup(ctx) {
  return lifecycle(ctx, async (token) => {
    const timer = await readTimer(ctx);
    if (!timer) {
      await cancelSchedules(ctx, token);
      await saveTimer(ctx, null, token);
      return null;
    }
    if (timer.phase === "running") {
      if (timer.endsAt <= Date.now()) {
        await handleExpiry(ctx, timer.timerId, token);
        return await readTimer(ctx);
      }
      await saveTimer(ctx, timer, token);
      await updateHud(ctx, timer, token, { create: true });
      await scheduleRunningTimer(ctx, timer, token);
      return timer;
    }
    if (timer.phase === "paused") {
      await cancelSchedules(ctx, token);
      await saveTimer(ctx, timer, token);
      await updateHud(ctx, timer, token, { create: true });
      return timer;
    }
    if (timer.phase === "expired") {
      await cancelSchedules(ctx, token);
      if (timer.alertShownAt === null) {
        await handleExpiry(ctx, timer.timerId, token);
      } else {
        await saveTimer(ctx, timer, token);
      }
      return await readTimer(ctx);
    }
    return null;
  });
}

function assistantTimerSummary(timer, now = Date.now()) {
  if (!timer) {
    return { active: false, state: "idle", kind: null, stage: null, remainingSeconds: 0, label: null };
  }
  const leftMs = remainingMs(timer, now);
  return {
    active: timer.phase === "running" || timer.phase === "paused",
    state: timer.phase,
    kind: timer.kind,
    stage: timer.pomodoroStage,
    remainingSeconds: Math.ceil(leftMs / 1_000),
    remainingFormatted: formatRemaining(leftMs),
    label: timer.label,
    completedWorkCount: timer.completedWorkCount ?? 0,
  };
}

async function registerAssistantCapabilities(ctx) {
  if (!ctx.assistant?.registerCapability) return;

  await ctx.assistant.registerCapability(
    {
      id: "timer.start",
      label: "Iniciar cuenta atrás",
      description: "Inicia una cuenta atrás simple de los minutos indicados con etiqueta opcional.",
      inputSchema: {
        type: "object",
        properties: {
          minutes: { type: "integer", minimum: 1, maximum: 1440 },
          label: { type: "string", maxLength: MAX_LABEL_LENGTH },
        },
        required: ["minutes"],
        additionalProperties: false,
      },
    },
    async (input) => {
      const minutes = numericInteger(input?.minutes);
      if (!minutes || minutes < 1 || minutes > 1440) {
        return { ok: false, error: "Indica entre 1 y 1440 minutos." };
      }
      const timer = await startCountdown(ctx, minutes * 60_000, input?.label ?? null);
      return { ok: Boolean(timer), ...assistantTimerSummary(timer) };
    },
  );

  await ctx.assistant.registerCapability(
    {
      id: "focus.start",
      label: "Iniciar Pomodoro",
      description: "Inicia una sesión Pomodoro (trabajo y descanso). Permite elegir minutos de trabajo y descanso.",
      inputSchema: {
        type: "object",
        properties: {
          minutes: { type: "integer", minimum: 1, maximum: 180 },
          breakMinutes: { type: "integer", minimum: 1, maximum: 60 },
          label: { type: "string", maxLength: MAX_LABEL_LENGTH },
        },
        additionalProperties: false,
      },
    },
    async (input) => {
      const cfg = await readConfig(ctx);
      const defaults = resolvedPomodoroDefaults(cfg);
      const workMinutes = input?.minutes !== undefined ? numericInteger(input.minutes) : defaults.workMinutes;
      const breakMinutes = input?.breakMinutes !== undefined ? numericInteger(input.breakMinutes) : defaults.breakMinutes;
      if (!workMinutes || workMinutes < 1 || workMinutes > 180 || !breakMinutes || breakMinutes < 1 || breakMinutes > 60) {
        return { ok: false, error: "Duración Pomodoro no válida." };
      }
      const timer = await startPomodoro(ctx, { workMinutes, breakMinutes, label: input?.label ?? null });
      return { ok: Boolean(timer), ...assistantTimerSummary(timer) };
    },
  );

  const emptySchema = { type: "object", properties: {}, additionalProperties: false };

  await ctx.assistant.registerCapability(
    { id: "timer.status", label: "Estado del temporizador", description: "Consulta cuánto tiempo queda en la cuenta atrás o en el Pomodoro activo.", inputSchema: emptySchema },
    async () => ({ ok: true, ...assistantTimerSummary(await readTimer(ctx)) }),
  );
  await ctx.assistant.registerCapability(
    { id: "focus.status", label: "Estado de Pomodoro", description: "Consulta el estado del bloque Pomodoro actual.", inputSchema: emptySchema },
    async () => ({ ok: true, ...assistantTimerSummary(await readTimer(ctx)) }),
  );
  await ctx.assistant.registerCapability(
    { id: "timer.pause", label: "Pausar o reanudar temporizador", description: "Pausa o reanuda el temporizador o Pomodoro actual.", inputSchema: emptySchema },
    async () => ({ ok: true, ...assistantTimerSummary(await togglePause(ctx)) }),
  );
  await ctx.assistant.registerCapability(
    { id: "focus.skipToBreak", label: "Ir al descanso Pomodoro", description: "Termina el bloque de trabajo y comienza el descanso.", inputSchema: emptySchema },
    async () => ({ ok: true, ...assistantTimerSummary(await skipToBreak(ctx)) }),
  );
  await ctx.assistant.registerCapability(
    { id: "timer.cancel", label: "Cancelar temporizador", description: "Detiene y limpia el temporizador o Pomodoro actual.", inputSchema: emptySchema },
    async () => {
      await cancelTimer(ctx);
      return { ok: true, ...assistantTimerSummary(null) };
    },
  );
}

export function register(OpenPetsPlugin) {
  let context = null;
  OpenPetsPlugin.register({
    async start(ctx) {
      context = ctx;
      activateContext(ctx);
      await reconcileStartup(ctx);
      await registerAssistantCapabilities(ctx);
      if (ctx.ui?.overview?.onAction) {
        ctx.ui.overview.onAction(async (actionId) => {
          if (actionId === "start-pomodoro") await startPomodoro(ctx);
          else if (actionId === "countdown-1") await startCountdown(ctx, 60_000, null);
          else if (actionId === "countdown-5") await startCountdown(ctx, 5 * 60_000, null);
          else if (actionId === "countdown-25") await startCountdown(ctx, 25 * 60_000, null);
          else if (actionId === "toggle") await togglePause(ctx);
          else if (actionId === "add-5") await addFiveMinutes(ctx);
          else if (actionId === "skip-to-break") await skipToBreak(ctx);
          else if (actionId === "cancel") await cancelTimer(ctx);
        });
      }
    },
    async stop() {
      if (!context) return;
      const state = stateFor(context);
      state.stopped = true;
      state.generation += 1;
      releasePresentationHold(context);
      try { await state.hud?.dismiss(); } catch {}
      try { await state.alert?.handle.dismiss(); } catch {}
      state.hud = null;
      state.alert = null;
      activeContexts.delete(context);
      context = null;
    },
  });
}
