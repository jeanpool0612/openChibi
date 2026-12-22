// Bienestar y Agua (openpets.virtual-pet v3.0.0) — Mascota virtual + Recordatorio de agua unificados.

export const SCHEDULE_ID = "virtual-pet-tick";
export const WATER_SCHEDULE_ID = "virtual-pet-water-next";
export const WATER_MIDNIGHT_SCHEDULE_ID = "virtual-pet-water-midnight";
export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * 60_000;
export const WATER_SNOOZE_MS = 15 * MINUTE_MS;
export const DEFAULT_DAILY_WATER_GOAL = 8;

const MAX_HISTORY_DAYS = 14;
const MAX_TODAY_LOG = 24;
const PACE_MS = {
  gentle: 60 * MINUTE_MS,
  normal: 45 * MINUTE_MS,
  often: 30 * MINUTE_MS,
};

const pinnedBubbles = new WeakMap();
const activeWaterAlerts = new WeakMap();
const operationQueues = new WeakMap();
const resting = new WeakMap();

export function paceDelayMs(pace = "normal") {
  return PACE_MS[pace] ?? PACE_MS.normal;
}

export function localDateKey(ms = Date.now()) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function nextLocalDayMs(ms = Date.now()) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

function dayIndex(ms) {
  const d = new Date(ms);
  return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / DAY_MS);
}

export function dailyWaterGoalFromConfig(cfg = {}) {
  const value = Number(cfg?.dailyWaterGoal);
  if (!Number.isFinite(value)) return DEFAULT_DAILY_WATER_GOAL;
  return Math.max(1, Math.min(24, Math.round(value)));
}

function waterRemindersEnabledFromConfig(cfg = {}) {
  return cfg?.waterRemindersEnabled !== false;
}

function cleanDailyCounts(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries = Object.entries(raw)
    .filter(([key, count]) => /^\d{4}-\d{2}-\d{2}$/.test(key) && Number.isFinite(count) && count > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-MAX_HISTORY_DAYS);
  return Object.fromEntries(entries.map(([key, count]) => [key, Math.floor(count)]));
}

function cleanTodayLog(raw) {
  if (!raw || typeof raw !== "object") return { date: "", times: [] };
  const date = typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : "";
  const times = Array.isArray(raw.times)
    ? raw.times.filter((ms) => Number.isFinite(ms) && ms > 0).slice(-MAX_TODAY_LOG)
    : [];
  return { date, times };
}

function withStateOperation(ctx, operation) {
  const previous = operationQueues.get(ctx) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  operationQueues.set(ctx, current);
  return current.finally(() => {
    if (operationQueues.get(ctx) === current) operationQueues.delete(ctx);
  });
}

function getPinnedBubble(ctx) {
  return pinnedBubbles.get(ctx) ?? null;
}

function setPinnedBubble(ctx, handle) {
  if (handle) pinnedBubbles.set(ctx, handle);
  else pinnedBubbles.delete(ctx);
}

async function dismissActiveWaterAlert(ctx) {
  const alert = activeWaterAlerts.get(ctx);
  activeWaterAlerts.delete(ctx);
  if (!alert) return;
  try {
    await alert.dismiss();
  } catch {}
}

function reportPresentationError(ctx, operation, error) {
  void ctx.log.warn(`Bienestar y Agua ${operation} failed`, String(error));
}

function releaseResting(ctx) {
  const current = resting.get(ctx);
  resting.delete(ctx);
  if (current?.handle) {
    void current.handle.release().catch((error) => reportPresentationError(ctx, "rest release", error));
  }
}

function acquireResting(ctx, sleptUntil, now) {
  releaseResting(ctx);
  if (sleptUntil <= now) return;
  const request = { handle: null };
  resting.set(ctx, request);
  void ctx.pet.holdState("resting").then(async (handle) => {
    if (resting.get(ctx) !== request || Date.now() >= sleptUntil) {
      await handle.release();
      return;
    }
    request.handle = handle;
  }).catch((error) => {
    if (resting.get(ctx) === request) resting.delete(ctx);
    reportPresentationError(ctx, "rest presentation", error);
  });
}

function performAction(ctx, action, now, fallbackAction = null) {
  if (typeof ctx.pet?.perform !== "function") return;
  void ctx.pet.perform(action, { expiresAt: now + 10_000 }).then((result) => {
    if (result?.status === "unsupported" && fallbackAction) {
      performAction(ctx, fallbackAction, now);
      return;
    }
    if (result?.status === "failed") {
      reportPresentationError(ctx, `${action} presentation`, result.status);
    }
  }).catch((error) => reportPresentationError(ctx, `${action} presentation`, error));
}

export function cleanState(state = {}) {
  const current = state && typeof state === "object" ? state : {};
  const careCounts = current.careCounts && typeof current.careCounts === "object" ? current.careCounts : {};
  return {
    hydration: typeof current.hydration === "number" ? Math.max(0, Math.min(100, current.hydration)) : 80,
    hunger: typeof current.hunger === "number" ? Math.max(0, Math.min(100, current.hunger)) : 80,
    energy: typeof current.energy === "number" ? Math.max(0, Math.min(100, current.energy)) : 80,
    happiness: typeof current.happiness === "number" ? Math.max(0, Math.min(100, current.happiness)) : 80,
    affection: typeof current.affection === "number" ? Math.max(0, Math.min(100, current.affection)) : 50,
    level: typeof current.level === "number" ? Math.max(1, current.level) : 1,
    xp: typeof current.xp === "number" ? Math.max(0, current.xp) : 0,
    careCounts: {
      drank: typeof careCounts.drank === "number" ? careCounts.drank : 0,
      fed: typeof careCounts.fed === "number" ? careCounts.fed : 0,
      played: typeof careCounts.played === "number" ? careCounts.played : 0,
      petted: typeof careCounts.petted === "number" ? careCounts.petted : 0,
      napped: typeof careCounts.napped === "number" ? careCounts.napped : 0,
    },
    lastDrinkAt: Number.isFinite(current.lastDrinkAt) ? current.lastDrinkAt : 0,
    waterPausedUntil: Number.isFinite(current.waterPausedUntil) ? current.waterPausedUntil : 0,
    waterNextDueAt: Number.isFinite(current.waterNextDueAt) ? current.waterNextDueAt : 0,
    waterStreakDays: Number.isFinite(current.waterStreakDays) && current.waterStreakDays > 0 ? Math.floor(current.waterStreakDays) : 0,
    lastWaterStreakDate: typeof current.lastWaterStreakDate === "string" ? current.lastWaterStreakDate : "",
    dailyWaterCounts: cleanDailyCounts(current.dailyWaterCounts),
    todayWaterLog: cleanTodayLog(current.todayWaterLog),
    lastSeenAt: typeof current.lastSeenAt === "number" ? current.lastSeenAt : 0,
    lastNudgeAt: typeof current.lastNudgeAt === "number" ? current.lastNudgeAt : 0,
    sleptUntil: typeof current.sleptUntil === "number" ? current.sleptUntil : 0,
    lastActionAt: typeof current.lastActionAt === "number" ? current.lastActionAt : 0,
  };
}

export function getTodayWaterCount(state, now = Date.now()) {
  const cleaned = cleanState(state);
  return cleaned.dailyWaterCounts[localDateKey(now)] ?? 0;
}

export function getTodayWaterTimes(state, now = Date.now()) {
  const cleaned = cleanState(state);
  const today = localDateKey(now);
  return cleaned.todayWaterLog.date === today ? cleaned.todayWaterLog.times : [];
}

export function getMood(state, now) {
  if (now < state.sleptUntil) {
    return "sleeping";
  }
  if (typeof state.hydration === "number" && state.hydration < 30) {
    return "thirsty";
  }
  if (state.hunger < 30) {
    return "hungry";
  }
  if (state.energy < 30) {
    return "tired";
  }
  if (state.happiness < 30) {
    return "bored";
  }
  const hydration = typeof state.hydration === "number" ? state.hydration : 80;
  if ((hydration + state.energy + state.happiness + state.affection) / 4 >= 75) {
    return "happy";
  }
  return "content";
}

function wakeUpIfSleeping(state, now) {
  if (state.sleptUntil > now) {
    return { ...state, sleptUntil: 0 };
  }
  return state;
}

export function addXp(state, amount) {
  let xp = state.xp + amount;
  let level = state.level;
  let leveledUp = false;
  while (xp >= level * 50) {
    xp -= level * 50;
    level += 1;
    leveledUp = true;
  }
  return { xp, level, leveledUp };
}

export function applyDecay(state, elapsedMs, now) {
  const lastSeen = state.lastSeenAt || now;

  let sleepMs = 0;
  if (state.sleptUntil > lastSeen) {
    const sleepEnd = Math.min(state.sleptUntil, now);
    sleepMs = sleepEnd - lastSeen;
  }
  const wakeMs = Math.max(0, elapsedMs - sleepMs);

  const sleepHours = sleepMs / 3600000;
  const wakeHours = wakeMs / 3600000;

  const baseHydration = typeof state.hydration === "number" ? state.hydration : 80;
  const newHydration = baseHydration - wakeHours * 20 - sleepHours * 4;
  const newHunger = state.hunger - wakeHours * 2 - sleepHours * 2;
  const newEnergy = state.energy - wakeHours * 3 + sleepHours * 15;
  const newHappiness = state.happiness - wakeHours * 2 - sleepHours * 0.5;
  const newAffection = state.affection - wakeHours * 1;

  return {
    ...state,
    hydration: Math.max(0, Math.min(100, newHydration)),
    hunger: Math.max(0, Math.min(100, newHunger)),
    energy: Math.max(0, Math.min(100, newEnergy)),
    happiness: Math.max(0, Math.min(100, newHappiness)),
    affection: Math.max(0, Math.min(100, newAffection)),
  };
}

export function recordWaterDrinkState(state, now = Date.now()) {
  const current = cleanState(state);
  const today = localDateKey(now);
  const nextDailyWaterCounts = cleanDailyCounts({
    ...current.dailyWaterCounts,
    [today]: (current.dailyWaterCounts[today] ?? 0) + 1,
  });
  const previousTimes = current.todayWaterLog.date === today ? current.todayWaterLog.times : [];
  const nextTodayWaterLog = {
    date: today,
    times: [...previousTimes, now].slice(-MAX_TODAY_LOG),
  };

  let waterStreakDays = current.waterStreakDays;
  let lastWaterStreakDate = current.lastWaterStreakDate;
  if (current.lastWaterStreakDate !== today) {
    const previousDay = current.lastDrinkAt ? dayIndex(current.lastDrinkAt) : null;
    const currentDay = dayIndex(now);
    waterStreakDays = previousDay === currentDay - 1 ? current.waterStreakDays + 1 : 1;
    lastWaterStreakDate = today;
  }

  const nextHydration = Math.min(100, Math.max(85, current.hydration + 35));
  const nextHappiness = Math.min(100, current.happiness + 8);
  const nextAffection = Math.min(100, current.affection + 5);
  const xpInfo = addXp(current, 6);

  return {
    state: {
      ...current,
      hydration: nextHydration,
      happiness: nextHappiness,
      affection: nextAffection,
      xp: xpInfo.xp,
      level: xpInfo.level,
      careCounts: {
        ...current.careCounts,
        drank: current.careCounts.drank + 1,
      },
      lastDrinkAt: now,
      waterPausedUntil: 0,
      waterStreakDays,
      lastWaterStreakDate,
      dailyWaterCounts: nextDailyWaterCounts,
      todayWaterLog: nextTodayWaterLog,
      lastActionAt: now,
      lastSeenAt: now,
    },
    leveledUp: xpInfo.leveledUp,
    todayCount: nextDailyWaterCounts[today] ?? 1,
    advancedStreak: lastWaterStreakDate !== current.lastWaterStreakDate && waterStreakDays >= 2,
  };
}

async function readConfig(ctx) {
  try {
    return (await ctx.config.get()) ?? {};
  } catch {
    return {};
  }
}

async function playActionSound(ctx) {
  try {
    const cfg = await readConfig(ctx);
    if (cfg.sound) {
      await ctx.audio.play(cfg.sound);
    }
  } catch {}
}

export async function updatePinned(ctx, state, now = Date.now()) {
  const cfg = await readConfig(ctx);
  if (cfg.showStats === false) {
    const pinned = getPinnedBubble(ctx);
    if (pinned) {
      try { await pinned.dismiss(); } catch {}
      setPinnedBubble(ctx, null);
    }
    return;
  }

  const cleaned = cleanState(state);
  const todayCount = getTodayWaterCount(cleaned, now);
  const goal = dailyWaterGoalFromConfig(cfg);
  const spec = {
    tone: cleaned.hydration < 30 ? "warning" : "info",
    sticky: true,
    pin: true,
    dismissOn: [],
    priority: "normal",
    hud: {
      items: [
        {
          icon: "droplet",
          value: Math.round(cleaned.hydration),
          tone: cleaned.hydration < 30 ? "red" : "blue",
          label: ctx.t("hud.water", { count: todayCount, goal }),
        },
        { icon: "zap", value: Math.round(cleaned.energy), tone: "amber", label: ctx.t("hud.energy") },
        { icon: "play", value: Math.round(cleaned.happiness), tone: "green", label: ctx.t("hud.play") },
        { icon: "heart", value: Math.round(cleaned.affection), tone: "pink", label: ctx.t("hud.bond") },
      ],
    },
  };

  const pinnedBubble = getPinnedBubble(ctx);
  if (pinnedBubble) {
    try {
      await pinnedBubble.update(spec);
      return;
    } catch {
      setPinnedBubble(ctx, null);
    }
  }

  try {
    const nextBubble = await ctx.ui.bubble(spec);
    nextBubble.onDismiss(() => {
      if (getPinnedBubble(ctx)?.id === nextBubble.id) {
        setPinnedBubble(ctx, null);
      }
    });
    setPinnedBubble(ctx, nextBubble);
  } catch {}
}

async function scheduleMidnightReset(ctx, now = Date.now()) {
  try {
    await ctx.schedule.cancel(WATER_MIDNIGHT_SCHEDULE_ID);
    const delayMs = Math.max(1_000, nextLocalDayMs(now) - now + 1_000);
    await ctx.schedule.once(WATER_MIDNIGHT_SCHEDULE_ID, delayMs, () => handleMidnightReset(ctx));
  } catch {}
}

async function handleMidnightReset(ctx) {
  return withStateOperation(ctx, async () => {
    const now = Date.now();
    const state = cleanState(await ctx.storage.get("state"));
    const nextState = state.waterPausedUntil > 0 && state.waterPausedUntil <= now
      ? { ...state, waterPausedUntil: 0, lastSeenAt: now }
      : { ...state, lastSeenAt: now };
    await ctx.storage.set("state", nextState);
    await updatePinned(ctx, nextState, now);
    await syncOverview(ctx, nextState, now);
    await scheduleMidnightReset(ctx, now);
    return nextState;
  });
}

async function scheduleWaterAt(ctx, targetMs, state, now = Date.now()) {
  const cfg = await readConfig(ctx);
  try {
    await ctx.schedule.cancel(WATER_SCHEDULE_ID);
  } catch {}
  if (!waterRemindersEnabledFromConfig(cfg)) {
    const saved = cleanState({ ...state, waterNextDueAt: 0 });
    await ctx.storage.set("state", saved);
    return saved;
  }
  const effectiveTarget = Math.max(now + 1_000, targetMs, state.waterPausedUntil || 0);
  const saved = cleanState({ ...state, waterNextDueAt: effectiveTarget });
  await ctx.storage.set("state", saved);
  try {
    await ctx.schedule.once(WATER_SCHEDULE_ID, Math.max(1, effectiveTarget - now), () => fireScheduledWaterReminder(ctx, effectiveTarget));
  } catch {}
  return saved;
}

async function fireScheduledWaterReminder(ctx, dueAt) {
  const state = cleanState(await ctx.storage.get("state"));
  if (state.waterNextDueAt !== dueAt) return false;
  const now = Date.now();
  if (now < dueAt) {
    await scheduleWaterAt(ctx, dueAt, state, now);
    return false;
  }
  return fireWaterReminder(ctx, now);
}

export async function fireWaterReminder(ctx, now = Date.now()) {
  return withStateOperation(ctx, async () => {
    const cfg = await readConfig(ctx);
    const current = cleanState(await ctx.storage.get("state"));
    if (current.waterPausedUntil > now) {
      await scheduleWaterAt(ctx, current.waterPausedUntil, current, now);
      return false;
    }

    // Chibi gets thirsty right when it is time for the user to drink water.
    const thirstyState = cleanState({
      ...current,
      hydration: Math.min(current.hydration, 25),
      lastSeenAt: now,
    });
    await ctx.storage.set("state", thirstyState);
    await updatePinned(ctx, thirstyState, now);
    await syncOverview(ctx, thirstyState, now);
    await playActionSound(ctx);
    await dismissActiveWaterAlert(ctx);

    const todayCount = getTodayWaterCount(thirstyState, now);
    const goal = dailyWaterGoalFromConfig(cfg);
    let answered = false;

    const handleAction = async (actionId) => {
      if (answered) return;
      answered = true;
      activeWaterAlerts.delete(ctx);
      if (actionId === "drank") {
        await drink(ctx, Date.now(), { speak: true });
        return;
      }
      if (actionId === "later") {
        await snoozeWaterReminder(ctx, Date.now());
      }
    };

    try {
      const bubble = await ctx.ui.alert({
        title: ctx.t("alert.thirsty.title"),
        text: ctx.t("alert.thirsty.text", { count: todayCount, goal }),
        tone: "info",
        priority: "high",
        actions: [
          { id: "drank", label: ctx.t("action.drank"), style: "primary" },
          { id: "later", label: ctx.t("action.later") },
        ],
      });
      activeWaterAlerts.set(ctx, bubble);
      bubble.onAction(handleAction);
      bubble.onDismiss(async () => {
        if (activeWaterAlerts.get(ctx)?.id === bubble.id) {
          activeWaterAlerts.delete(ctx);
        }
        if (answered) return;
        answered = true;
        await snoozeWaterReminder(ctx, Date.now(), paceDelayMs(cfg.waterPace));
      });
      return true;
    } catch {
      try {
        await ctx.pet.speak(ctx.t("alert.thirsty.text", { count: todayCount, goal }));
      } catch {}
      await scheduleWaterAt(ctx, now + paceDelayMs(cfg.waterPace), thirstyState, now);
      return false;
    }
  });
}

async function snoozeWaterReminder(ctx, now = Date.now(), delayMs = WATER_SNOOZE_MS) {
  return withStateOperation(ctx, async () => {
    const state = cleanState(await ctx.storage.get("state"));
    const saved = await scheduleWaterAt(ctx, now + delayMs, state, now);
    await syncOverview(ctx, saved, now);
    return saved;
  });
}

export async function drink(ctx, now = Date.now(), { speak = true } = {}) {
  return withStateOperation(ctx, async () => {
    await dismissActiveWaterAlert(ctx);
    const cfg = await readConfig(ctx);
    const goal = dailyWaterGoalFromConfig(cfg);
    const state = cleanState(await ctx.storage.get("state"));
    const awake = wakeUpIfSleeping(state, now);
    const outcome = recordWaterDrinkState(awake, now);
    const saved = await scheduleWaterAt(ctx, now + paceDelayMs(cfg.waterPace), outcome.state, now);

    releaseResting(ctx);
    await playActionSound(ctx);

    try {
      const reachedGoal = outcome.todayCount === goal;
      performAction(ctx, reachedGoal || outcome.advancedStreak ? "celebrate" : "acknowledge", now);
      if (speak) {
        if (outcome.leveledUp) {
          await ctx.pet.speak(ctx.t("speech.levelup"));
        } else if (reachedGoal) {
          await ctx.pet.speak(ctx.t("speech.drink.goal", { count: outcome.todayCount, goal }));
        } else if (outcome.advancedStreak) {
          await ctx.pet.speak(ctx.t("speech.drink.streak", { count: outcome.todayCount, goal, streakDays: saved.waterStreakDays }));
        } else {
          const idx = Math.floor(Math.random() * 3);
          await ctx.pet.speak(ctx.t(`speech.drink.${idx}`, { count: outcome.todayCount, goal }));
        }
      }
    } catch {}

    await updatePinned(ctx, saved, now);
    await syncOverview(ctx, saved, now);
    await scheduleMidnightReset(ctx, now);
    return saved;
  });
}

export async function pauseWaterToday(ctx, now = Date.now(), { speak = true } = {}) {
  return withStateOperation(ctx, async () => {
    await dismissActiveWaterAlert(ctx);
    const pausedUntil = nextLocalDayMs(now);
    const state = cleanState(await ctx.storage.get("state"));
    const saved = await scheduleWaterAt(ctx, pausedUntil, { ...state, waterPausedUntil: pausedUntil }, now);
    if (speak) {
      try {
        await ctx.pet.speak(ctx.t("speech.waterPaused"));
      } catch {}
    }
    await updatePinned(ctx, saved, now);
    await syncOverview(ctx, saved, now);
    return saved;
  });
}

export async function resumeWaterToday(ctx, now = Date.now(), { speak = true } = {}) {
  return withStateOperation(ctx, async () => {
    await dismissActiveWaterAlert(ctx);
    const cfg = await readConfig(ctx);
    const state = cleanState(await ctx.storage.get("state"));
    const saved = await scheduleWaterAt(ctx, now + paceDelayMs(cfg.waterPace), { ...state, waterPausedUntil: 0 }, now);
    if (speak) {
      try {
        await ctx.pet.speak(ctx.t("speech.waterResumed"));
      } catch {}
    }
    await updatePinned(ctx, saved, now);
    await syncOverview(ctx, saved, now);
    return saved;
  });
}

export async function maybeNudge(ctx, state, now = Date.now()) {
  const config = await readConfig(ctx);
  if (config.nudges !== true) return;

  const isThirsty = state.hydration < 30;
  const isHungry = state.hunger < 30;
  const isTired = state.energy < 30;
  const isBored = state.happiness < 30;
  const isNeglected = state.affection < 30;

  if (isThirsty || isHungry || isTired || isBored || isNeglected) {
    const nudgeCooldown = 6 * 3600_000;
    if (state.lastNudgeAt === 0 || now - state.lastNudgeAt >= nudgeCooldown) {
      state.lastNudgeAt = now;
      await ctx.storage.set("state", state);

      let speechKey = "nudge.neglected";
      if (isThirsty) speechKey = "nudge.thirsty";
      else if (isHungry) speechKey = "nudge.hungry";
      else if (isTired) speechKey = "nudge.tired";
      else if (isBored) speechKey = "nudge.bored";

      try {
        await ctx.pet.speak(ctx.t(speechKey));
      } catch {}
    }
  }
}

async function scheduleNextTick(ctx, state, now = Date.now()) {
  try {
    await ctx.schedule.cancel(SCHEDULE_ID);
    const checkInterval = 15 * 60_000;
    const delay = state.sleptUntil > now ? Math.min(checkInterval, state.sleptUntil - now) : checkInterval;
    await ctx.schedule.once(SCHEDULE_ID, delay, () => reconcile(ctx));
  } catch {}
}

export async function feed(ctx, now = Date.now(), { speak = true } = {}) {
  return withStateOperation(ctx, async () => {
    const state = cleanState(await ctx.storage.get("state"));
    const cleanActive = wakeUpIfSleeping(state, now);

    const hunger = Math.min(100, cleanActive.hunger + 25);
    const energy = Math.min(100, cleanActive.energy + 10);
    const xpInfo = addXp(cleanActive, 5);
    const careCounts = { ...cleanActive.careCounts, fed: cleanActive.careCounts.fed + 1 };

    const newState = {
      ...cleanActive,
      hunger,
      energy,
      xp: xpInfo.xp,
      level: xpInfo.level,
      careCounts,
      lastActionAt: now,
      lastSeenAt: now,
    };

    await ctx.storage.set("state", newState);
    releaseResting(ctx);
    await playActionSound(ctx);

    try {
      performAction(ctx, "eat", now, "celebrate");
      if (speak) {
        if (xpInfo.leveledUp) {
          await ctx.pet.speak(ctx.t("speech.levelup"));
        } else {
          const idx = Math.floor(Math.random() * 4);
          await ctx.pet.speak(ctx.t(`speech.feed.${idx}`));
        }
      }
    } catch {}

    await updatePinned(ctx, newState, now);
    await syncOverview(ctx, newState, now);
    return newState;
  });
}

export async function play(ctx, now = Date.now(), { speak = true } = {}) {
  return withStateOperation(ctx, async () => {
    const state = cleanState(await ctx.storage.get("state"));
    const cleanActive = wakeUpIfSleeping(state, now);

    const happiness = Math.min(100, cleanActive.happiness + 25);
    const energy = Math.max(0, cleanActive.energy - 15);
    const xpInfo = addXp(cleanActive, 5);
    const careCounts = { ...cleanActive.careCounts, played: cleanActive.careCounts.played + 1 };

    const newState = {
      ...cleanActive,
      happiness,
      energy,
      xp: xpInfo.xp,
      level: xpInfo.level,
      careCounts,
      lastActionAt: now,
      lastSeenAt: now,
    };

    await ctx.storage.set("state", newState);
    releaseResting(ctx);
    await playActionSound(ctx);

    try {
      performAction(ctx, "celebrate", now);
      if (speak) {
        if (xpInfo.leveledUp) {
          await ctx.pet.speak(ctx.t("speech.levelup"));
        } else {
          const idx = Math.floor(Math.random() * 4);
          await ctx.pet.speak(ctx.t(`speech.play.${idx}`));
        }
      }
    } catch {}

    await updatePinned(ctx, newState, now);
    await syncOverview(ctx, newState, now);
    return newState;
  });
}

export async function pet(ctx, now = Date.now(), { speak = true } = {}) {
  return withStateOperation(ctx, async () => {
    const state = cleanState(await ctx.storage.get("state"));
    const cleanActive = wakeUpIfSleeping(state, now);

    const affection = Math.min(100, cleanActive.affection + 15);
    const happiness = Math.min(100, cleanActive.happiness + 10);
    const xpInfo = addXp(cleanActive, 3);
    const careCounts = { ...cleanActive.careCounts, petted: cleanActive.careCounts.petted + 1 };

    const newState = {
      ...cleanActive,
      affection,
      happiness,
      xp: xpInfo.xp,
      level: xpInfo.level,
      careCounts,
      lastActionAt: now,
      lastSeenAt: now,
    };

    await ctx.storage.set("state", newState);
    releaseResting(ctx);
    await playActionSound(ctx);

    try {
      performAction(ctx, "petted", now, "acknowledge");
      if (speak) {
        if (xpInfo.leveledUp) {
          await ctx.pet.speak(ctx.t("speech.levelup"));
        } else {
          const idx = Math.floor(Math.random() * 4);
          await ctx.pet.speak(ctx.t(`speech.pet.${idx}`));
        }
      }
    } catch {}

    await updatePinned(ctx, newState, now);
    await syncOverview(ctx, newState, now);
    return newState;
  });
}

export async function nap(ctx, now = Date.now(), { speak = true } = {}) {
  return withStateOperation(ctx, async () => {
    const state = cleanState(await ctx.storage.get("state"));

    const energy = Math.min(100, state.energy + 40);
    const sleptUntil = now + 15 * 60_000;
    const xpInfo = addXp(state, 5);
    const careCounts = { ...state.careCounts, napped: state.careCounts.napped + 1 };

    const newState = {
      ...state,
      energy,
      sleptUntil,
      xp: xpInfo.xp,
      level: xpInfo.level,
      careCounts,
      lastActionAt: now,
      lastSeenAt: now,
    };

    await ctx.storage.set("state", newState);
    await playActionSound(ctx);

    try {
      acquireResting(ctx, sleptUntil, now);
      if (speak) {
        if (xpInfo.leveledUp) {
          await ctx.pet.speak(ctx.t("speech.levelup"));
        } else {
          const idx = Math.floor(Math.random() * 4);
          await ctx.pet.speak(ctx.t(`speech.nap.${idx}`));
        }
      }
    } catch {}

    await updatePinned(ctx, newState, now);
    await syncOverview(ctx, newState, now);
    await scheduleNextTick(ctx, newState, now);
    return newState;
  });
}

export async function wake(ctx, now = Date.now()) {
  return withStateOperation(ctx, async () => {
    const state = cleanState(await ctx.storage.get("state"));
    const nextState = { ...wakeUpIfSleeping(state, now), lastSeenAt: now };
    await ctx.storage.set("state", nextState);
    releaseResting(ctx);
    await updatePinned(ctx, nextState, now);
    await syncOverview(ctx, nextState, now);
    return nextState;
  });
}

function careBarTone(value, healthyTone) {
  if (value < 30) return "red";
  if (value < 60) return "amber";
  return healthyTone;
}

const MOOD_OVERVIEW_TONE = {
  happy: "success",
  content: "info",
  sleeping: "info",
  thirsty: "warning",
  hungry: "warning",
  tired: "warning",
  bored: "warning",
};

function formatLocalTime(ctx, ms) {
  try {
    return new Intl.DateTimeFormat(ctx.locale || "es", { timeStyle: "short" }).format(new Date(ms));
  } catch {
    return new Date(ms).toTimeString().slice(0, 5);
  }
}

function formatShortWeekday(ctx, date) {
  try {
    return new Intl.DateTimeFormat(ctx.locale || "es", { weekday: "short" }).format(date).slice(0, 12);
  } catch {
    return ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"][date.getDay()];
  }
}

async function syncOverview(ctx, state, now = Date.now()) {
  if (!ctx.ui?.overview?.set) return;
  const cleaned = cleanState(state);
  const cfg = await readConfig(ctx);
  const goal = dailyWaterGoalFromConfig(cfg);
  const todayCount = getTodayWaterCount(cleaned, now);
  const todayTimes = getTodayWaterTimes(cleaned, now);
  const mood = getMood(cleaned, now);
  const sleeping = now < cleaned.sleptUntil;
  const waterPaused = cleaned.waterPausedUntil > now;
  const hydration = Math.round(cleaned.hydration);
  const energy = Math.round(cleaned.energy);
  const happiness = Math.round(cleaned.happiness);
  const affection = Math.round(cleaned.affection);

  const blocks = [];
  if (waterPaused) {
    blocks.push({
      type: "notice",
      tone: "warning",
      title: ctx.t("overview.waterPausedTitle"),
      text: ctx.t("overview.waterPausedText"),
      actions: [{ id: "resume-water", label: ctx.t("overview.action.resumeWater"), style: "primary" }],
    });
  }

  blocks.push({
    type: "actions",
    items: [
      { id: "drink", label: ctx.t("overview.action.drink"), style: "primary" },
      { id: "play", label: ctx.t("command.play.title") },
      { id: "pet", label: ctx.t("command.pet.title") },
      sleeping
        ? { id: "wake", label: ctx.t("overview.action.wake") }
        : { id: "nap", label: ctx.t("command.nap.title") },
      waterPaused
        ? { id: "resume-water", label: ctx.t("overview.action.resumeWater") }
        : { id: "pause-water", label: ctx.t("overview.action.pauseWater") },
    ],
  });

  blocks.push({
    type: "progress",
    items: [
      {
        label: ctx.t("overview.waterGoalLabel"),
        value: todayCount,
        max: goal,
        displayValue: ctx.t("overview.waterGoalProgress", { count: todayCount, goal }),
        tone: todayCount >= goal ? "green" : "blue",
      },
    ],
  });

  blocks.push({
    type: "metrics",
    items: [
      {
        label: ctx.t("overview.metric.mood"),
        value: ctx.t(`overview.mood.${mood}`),
        tone: MOOD_OVERVIEW_TONE[mood] ?? "neutral",
      },
      {
        label: ctx.t("overview.metric.todayWater"),
        value: `${todayCount}/${goal}`,
        tone: todayCount >= goal ? "success" : "info",
      },
      {
        label: ctx.t("overview.metric.streak"),
        value: ctx.t("overview.streakValue", { days: cleaned.waterStreakDays }),
      },
      {
        label: ctx.t("overview.metric.nextWater"),
        value: waterPaused
          ? ctx.t("overview.metric.paused")
          : cleaned.waterNextDueAt > now
            ? formatLocalTime(ctx, cleaned.waterNextDueAt)
            : "—",
      },
      {
        label: ctx.t("overview.metric.level"),
        value: ctx.t("overview.levelValue", { level: cleaned.level }),
        tone: "info",
      },
    ],
  });

  blocks.push({
    type: "progress",
    title: ctx.t("overview.careTitle"),
    items: [
      { label: ctx.t("hud.water", { count: todayCount, goal }), value: hydration, max: 100, displayValue: `${hydration}%`, tone: careBarTone(hydration, "blue") },
      { label: ctx.t("hud.energy"), value: energy, max: 100, displayValue: `${energy}%`, tone: careBarTone(energy, "amber") },
      { label: ctx.t("hud.play"), value: happiness, max: 100, displayValue: `${happiness}%`, tone: careBarTone(happiness, "green") },
      { label: ctx.t("hud.bond"), value: affection, max: 100, displayValue: `${affection}%`, tone: careBarTone(affection, "pink") },
    ],
  });

  const weekBars = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const dayDate = new Date(now - offset * DAY_MS);
    const key = localDateKey(dayDate.getTime());
    weekBars.push({
      label: offset === 0 ? ctx.t("overview.todayLabel") : formatShortWeekday(ctx, dayDate),
      value: cleaned.dailyWaterCounts[key] ?? 0,
      highlight: offset === 0,
    });
  }
  blocks.push({
    type: "bars",
    title: ctx.t("overview.weeklyWaterTitle"),
    unit: ctx.t("overview.unitGlasses"),
    target: goal,
    items: weekBars,
  });

  blocks.push({
    type: "list",
    title: ctx.t("overview.todayLogTitle"),
    empty: ctx.t("overview.todayLogEmpty"),
    items: [...todayTimes].reverse().slice(0, 12).map((ms) => ({
      label: formatLocalTime(ctx, ms),
      detail: ctx.t("overview.drinkEntryDetail"),
    })),
  });

  blocks.push({
    type: "metrics",
    title: ctx.t("overview.lifetimeTitle"),
    items: [
      { label: ctx.t("overview.count.drank"), value: String(cleaned.careCounts.drank) },
      { label: ctx.t("overview.count.played"), value: String(cleaned.careCounts.played) },
      { label: ctx.t("overview.count.petted"), value: String(cleaned.careCounts.petted) },
      { label: ctx.t("overview.count.napped"), value: String(cleaned.careCounts.napped) },
    ],
  });

  try {
    await ctx.ui.overview.set({ updatedAt: now, blocks });
  } catch {}
}

export async function showStatus(ctx, now = Date.now(), { speak = true } = {}) {
  return withStateOperation(ctx, async () => {
    const cfg = await readConfig(ctx);
    const goal = dailyWaterGoalFromConfig(cfg);
    const state = cleanState(await ctx.storage.get("state"));
    const todayCount = getTodayWaterCount(state, now);
    await updatePinned(ctx, state, now);
    await syncOverview(ctx, state, now);

    const mood = getMood(state, now);
    if (speak) {
      try {
        await ctx.pet.speak(ctx.t(`speech.status.${mood}`, { count: todayCount, goal }));
      } catch {}
    }
    return state;
  });
}

async function readAssistantStatus(ctx, now = Date.now()) {
  return withStateOperation(ctx, async () => {
    const state = cleanState(await ctx.storage.get("state"));
    if (state.lastSeenAt > 0 && now > state.lastSeenAt) {
      return cleanState(applyDecay(state, now - state.lastSeenAt, now));
    }
    return state;
  });
}

export async function reconcile(ctx, now = Date.now()) {
  return withStateOperation(ctx, async () => {
    const cfg = await readConfig(ctx);
    const rawState = await ctx.storage.get("state");
    const state = cleanState(rawState);

    let updatedState;
    if (state.lastSeenAt > 0) {
      const elapsedMs = Math.max(0, now - state.lastSeenAt);
      updatedState = applyDecay(state, elapsedMs, now);
    } else {
      updatedState = state;
    }

    updatedState.lastSeenAt = now;
    let savedState = cleanState(updatedState);
    await ctx.storage.set("state", savedState);

    if (savedState.sleptUntil > now) {
      if (!resting.has(ctx)) acquireResting(ctx, savedState.sleptUntil, now);
    } else {
      releaseResting(ctx);
    }

    if (waterRemindersEnabledFromConfig(cfg)) {
      const nextDue = savedState.waterPausedUntil > now
        ? savedState.waterPausedUntil
        : savedState.waterNextDueAt > now
          ? savedState.waterNextDueAt
          : now + paceDelayMs(cfg.waterPace);
      savedState = await scheduleWaterAt(ctx, nextDue, savedState, now);
    } else {
      try { await ctx.schedule.cancel(WATER_SCHEDULE_ID); } catch {}
    }

    await updatePinned(ctx, savedState, now);
    await syncOverview(ctx, savedState, now);
    await maybeNudge(ctx, savedState, now);
    await scheduleNextTick(ctx, savedState, now);
    await scheduleMidnightReset(ctx, now);
    return savedState;
  });
}

const assistantInputSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

const MOOD_FALLBACK_ES = {
  happy: "feliz",
  content: "contento",
  sleeping: "descansando",
  thirsty: "con sed",
  hungry: "con hambre",
  tired: "cansado",
  bored: "inquieto",
};

function localizedMoodLabel(ctx, moodKey) {
  const key = `overview.mood.${moodKey}`;
  const translated = typeof ctx?.t === "function" ? ctx.t(key) : "";
  if (translated && translated !== key) {
    return translated.toLowerCase();
  }
  return MOOD_FALLBACK_ES[moodKey] ?? moodKey;
}

async function assistantStateResult(ctx, action, state, now) {
  const cfg = await readConfig(ctx);
  const goal = dailyWaterGoalFromConfig(cfg);
  const cleaned = cleanState(state);
  const moodKey = getMood(cleaned, now);
  const todayWaterCount = getTodayWaterCount(cleaned, now);
  return {
    ok: true,
    action,
    mood: localizedMoodLabel(ctx, moodKey),
    isSleeping: now < cleaned.sleptUntil,
    water: {
      todayCount: todayWaterCount,
      dailyGoal: goal,
      streakDays: cleaned.waterStreakDays,
      pausedToday: cleaned.waterPausedUntil > now,
      hydration: Math.round(cleaned.hydration),
    },
    state: {
      ...cleaned,
      hydration: Math.round(cleaned.hydration),
      hunger: Math.round(cleaned.hunger),
      energy: Math.round(cleaned.energy),
      happiness: Math.round(cleaned.happiness),
      affection: Math.round(cleaned.affection),
    },
  };
}

async function runAssistantAction(ctx, action, actionHandler) {
  const now = Date.now();
  const state = await actionHandler(ctx, now, { speak: false });
  return assistantStateResult(ctx, action, state, now);
}

async function registerAssistantCapabilities(ctx) {
  const capabilities = [
    ["virtual-pet.status", "Ver estado de bienestar", "Consulta las barras de bienestar de Chibi (agua, descanso, movimiento, vínculo) y los vasos de agua bebidos hoy.", (context) => runAssistantAction(context, "status", readAssistantStatus)],
    ["virtual-pet.drink", "Dar agua / registrar vaso", "Dale agua a Chibi y suma un vaso de agua al contador diario del usuario.", (context) => runAssistantAction(context, "drink", drink)],
    ["virtual-pet.feed", "Dar snack", "Dale un snack a Chibi y devuelve su estado actualizado.", (context) => runAssistantAction(context, "feed", feed)],
    ["virtual-pet.play", "Estirar / jugar", "Haz una pausa activa o juega con Chibi y devuelve su estado actualizado.", (context) => runAssistantAction(context, "play", play)],
    ["virtual-pet.pet", "Acariciar a Chibi", "Acaricia a Chibi para subir el vínculo.", (context) => runAssistantAction(context, "pet", pet)],
    ["virtual-pet.nap", "Descansar", "Deja que Chibi descanse 15 minutos.", (context) => runAssistantAction(context, "nap", nap)],
    ["water.status", "Consultar hidratación", "Consulta cuántos vasos de agua llevas hoy, tu racha y cuándo toca el próximo aviso.", (context) => runAssistantAction(context, "water-status", readAssistantStatus)],
    ["water.logDrink", "Registrar vaso de agua", "Registra un vaso de agua hoy y quita la sed a Chibi.", (context) => runAssistantAction(context, "drink", drink)],
    ["water.pauseToday", "Pausar avisos de agua hoy", "Pausa los recordatorios de agua hasta medianoche.", (context) => runAssistantAction(context, "pause-water", pauseWaterToday)],
  ];

  for (const [id, label, description, handler] of capabilities) {
    await ctx.assistant.registerCapability(
      { id, label, description, inputSchema: assistantInputSchema },
      () => handler(ctx),
    );
  }
}

export function register(OpenPetsPlugin) {
  let context = null;
  OpenPetsPlugin.register({
    async start(ctx) {
      context = ctx;
      await reconcile(ctx);
      await registerAssistantCapabilities(ctx);
      if (ctx.ui?.overview?.onAction) {
        ctx.ui.overview.onAction(async (actionId) => {
          if (actionId === "drink") await drink(ctx, Date.now(), { speak: false });
          else if (actionId === "pause-water") await pauseWaterToday(ctx, Date.now(), { speak: false });
          else if (actionId === "resume-water") await resumeWaterToday(ctx, Date.now(), { speak: false });
          else if (actionId === "feed") await feed(ctx, Date.now(), { speak: false });
          else if (actionId === "play") await play(ctx, Date.now(), { speak: false });
          else if (actionId === "pet") await pet(ctx, Date.now(), { speak: false });
          else if (actionId === "nap") await nap(ctx, Date.now(), { speak: false });
          else if (actionId === "wake") await wake(ctx, Date.now());
        });
      }

      try {
        ctx.events.on("pet:clicked", () => pet(ctx));
      } catch {}

      const icon = ctx.assets.icon("virtual-pet");

      await ctx.commands.register({ id: "drink", title: "$t:command.drink.title", description: "$t:command.drink.description", icon, placement: "top", priority: 2 }, () => drink(ctx));
      await ctx.commands.register({ id: "test-water", title: "$t:command.testWater.title", description: "$t:command.testWater.description", icon }, () => fireWaterReminder(ctx));
      await ctx.commands.register({ id: "pause-water", title: "$t:command.pauseWaterToday.title", description: "$t:command.pauseWaterToday.description", icon }, () => pauseWaterToday(ctx));
      await ctx.commands.register({ id: "play", title: "$t:command.play.title", description: "$t:command.play.description", icon }, () => play(ctx));
      await ctx.commands.register({ id: "pet", title: "$t:command.pet.title", description: "$t:command.pet.description", icon }, () => pet(ctx));
      await ctx.commands.register({ id: "nap", title: "$t:command.nap.title", description: "$t:command.nap.description", icon }, () => nap(ctx));
      await ctx.commands.register({ id: "feed", title: "$t:command.feed.title", description: "$t:command.feed.description", icon }, () => feed(ctx));
      await ctx.commands.register({ id: "status", title: "$t:command.status.title", description: "$t:command.status.description", icon }, () => showStatus(ctx));
    },
    async stop() {
      if (context) {
        releaseResting(context);
        await dismissActiveWaterAlert(context);
      }
      context = null;
    },
  });
}
