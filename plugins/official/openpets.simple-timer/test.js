// Golden test for unified Temporizador (openpets.simple-timer v3.0.0: cuenta atrás + Pomodoro en español).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  ADD_MINUTES,
  EXPIRY_SCHEDULE_ID,
  HUD_REFRESH_SCHEDULE_ID,
  LONG_BREAK_MINUTES,
  PRESET_MINUTES,
  cleanLabel,
  durationForValues,
  formatRemaining,
  parseStoredTimer,
  pomodoroBreakMinutesForCycle,
  register,
} from "./index.js";

let createTestHarness;
try {
  ({ createTestHarness } = await import("@open-pets/plugin-sdk/testing"));
} catch {
  ({ createTestHarness } = await import(new URL("../../../packages/sdk/dist/testing.js", import.meta.url)));
}

let activeHarness = null;
Object.defineProperty(Date, "now", {
  value: () => (activeHarness?.clock ? activeHarness.clock.now() : 1_000_000),
  configurable: true,
});

const LOCALES = {
  es: JSON.parse(await readFile(new URL("./locales/es.json", import.meta.url), "utf8")),
  en: JSON.parse(await readFile(new URL("./locales/en.json", import.meta.url), "utf8")),
};

const PERMISSIONS = [
  "pet:speak",
  "pet:reaction",
  "pet:interact",
  "pet:pin",
  "audio",
  "schedule",
  "storage",
  "commands",
  "status",
  "notify",
];

function options(nowMs, config = {}, locale = "es") {
  return { permissions: PERMISSIONS, config, locales: LOCALES, locale, nowMs };
}

async function advanceTo(harness, scheduleId) {
  const schedule = harness.calls.schedules.get(scheduleId);
  assert.ok(schedule, `expected schedule ${scheduleId}`);
  const delta = Math.max(1, schedule.dueMs - harness.clock.now() + 10);
  await harness.clock.advance(delta);
}

// 1) Pure helpers & Pomodoro cycle break calculation
assert.deepEqual(PRESET_MINUTES, [1, 5, 15, 25, 30, 60]);
assert.equal(durationForValues({ preset: "1", customMinutes: 0 }), 60_000);
assert.equal(durationForValues({ preset: "25", customMinutes: 10 }), 10 * 60_000);
assert.equal(durationForValues({ preset: "25", customMinutes: 1441 }), null);
assert.equal(cleanLabel("  Repaso\n  examen  "), "Repaso examen");
assert.equal(formatRemaining(65_000), "1:05");
assert.equal(pomodoroBreakMinutesForCycle(1, 5), 5);
assert.equal(pomodoroBreakMinutesForCycle(4, 5), LONG_BREAK_MINUTES);
assert.equal(
  parseStoredTimer({ version: 2, timerId: "t1", kind: "pomodoro", pomodoroStage: "work", startedAt: 1000, durationMs: 60_000, phase: "running", endsAt: 61_000, label: null })?.kind,
  "pomodoro",
);

// 2) Cuenta atrás simple de 1 minuto en español: inicia, muestra HUD, avisa al terminar, pospone y cierra
{
  const now = new Date(2026, 11, 22, 16, 0, 0).getTime();
  const h = createTestHarness(register, options(now, { defaultMode: "countdown", soundEnabled: true, osNotification: true }));
  h.system.set({ locale: "es" });
  activeHarness = h;
  await h.start();

  await h.runCommand("timer-1");
  h.expectStored("timer", (t) => t.kind === "countdown" && t.phase === "running" && t.durationMs === 60_000);
  assert.ok(h.calls.schedules.has(EXPIRY_SCHEDULE_ID));
  assert.ok(h.calls.schedules.has(HUD_REFRESH_SCHEDULE_ID));

  const hud = h.calls.bubbles.find((b) => b.pinned);
  assert.ok(hud, "active 1-min countdown must show pinned HUD");
  assert.deepEqual(hud.spec.actions?.map((a) => a.id), ["toggle", "add-5", "cancel"]);

  // Advance 1 minute -> Spanish alert + valid host sound ("alert") + OS notification
  await advanceTo(h, EXPIRY_SCHEDULE_ID);
  assert.equal(h.calls.alerts.length, 1);
  assert.ok(h.calls.alerts[0].bubble.spec.title.includes("Temporizador terminado"));
  assert.equal(h.calls.alerts[0].bubble.spec.sticky, true);
  assert.ok(h.calls.sounds.some((s) => s.sound === "alert"), "must play valid host sound 'alert'");
  assert.deepEqual(h.calls.alerts[0].bubble.spec.actions?.map((a) => a.id), ["snooze", "dismiss"]);
  h.expectNotified("terminado");
  h.expectStored("timer", (t) => t.phase === "expired" && t.alertShownAt !== null);

  // Dismiss clears expired state
  await h.fireBubbleAction(h.calls.alerts[0].bubble.handle.id, "dismiss");
  assert.equal(h.calls.storage.has("timer"), false);
  h.expectNoErrors();
  await h.stop();
}

// 3) Ciclo Pomodoro corto completo (1 min trabajo -> alerta descanso -> 1 min descanso -> alerta siguiente bloque)
{
  const now = new Date(2026, 11, 22, 17, 0, 0).getTime();
  const h = createTestHarness(register, options(now, { defaultMode: "pomodoro", soundEnabled: true, osNotification: true }));
  h.system.set({ locale: "es" });
  activeHarness = h;
  await h.start();

  // Start custom short Pomodoro: 1 min work / 1 min break
  await h.runCommand("start-pomodoro-custom", { workMinutes: 1, breakMinutes: 1, label: "Repaso Historia" });
  h.expectStored("timer", (t) => t.kind === "pomodoro" && t.pomodoroStage === "work" && t.durationMs === 60_000);
  assert.equal(h.companions.state("default"), "focusing", "Pomodoro work must hold focusing presentation state");

  const hud = h.calls.bubbles.find((b) => b.pinned);
  assert.deepEqual(hud?.spec.actions?.map((a) => a.id), ["toggle", "skip-to-break", "cancel"]);

  // Work finishes -> Spanish work-complete alert offering break
  await advanceTo(h, EXPIRY_SCHEDULE_ID);
  assert.equal(h.calls.alerts.length, 1);
  assert.ok(h.calls.alerts[0].bubble.spec.title.includes("Bloque de trabajo completado"));
  h.expectStored("timer", (t) => t.phase === "expired" && t.completedWorkCount === 1);

  // User clicks "Iniciar descanso"
  await h.fireBubbleAction(h.calls.alerts[0].bubble.handle.id, "start-break");
  h.expectStored("timer", (t) => t.kind === "pomodoro" && t.pomodoroStage === "break" && t.phase === "running" && t.durationMs === 60_000);
  assert.equal(h.companions.state("default"), "resting", "Pomodoro break must hold resting presentation state");

  // Break finishes -> Spanish break-complete alert offering next block
  await advanceTo(h, EXPIRY_SCHEDULE_ID);
  assert.equal(h.calls.alerts.length, 2);
  assert.ok(h.calls.alerts[1].bubble.spec.title.includes("Descanso terminado"));

  // User clicks "Por ahora no"
  await h.fireBubbleAction(h.calls.alerts[1].bubble.handle.id, "done");
  assert.equal(h.calls.storage.has("timer"), false);
  h.expectNoErrors();
  await h.stop();
}

// 4) Pause, +5 min, resume, and cancel work cleanly
{
  const now = new Date(2026, 11, 22, 18, 0, 0).getTime();
  const h = createTestHarness(register, options(now));
  activeHarness = h;
  await h.start();

  await h.runCommand("timer-5");
  const hud = h.calls.bubbles.find((b) => b.pinned);
  await h.fireBubbleAction(hud.handle.id, "toggle");
  h.expectStored("timer", (t) => t.phase === "paused");
  const pausedBefore = h.calls.storage.get("timer");

  await h.fireBubbleAction(hud.handle.id, "add-5");
  h.expectStored("timer", (t) => t.remainingMs === pausedBefore.remainingMs + ADD_MINUTES * 60_000);

  await h.fireBubbleAction(hud.handle.id, "toggle");
  h.expectStored("timer", (t) => t.phase === "running");

  await h.runCommand("cancel-timer");
  assert.equal(h.calls.storage.has("timer"), false);
  h.expectNoErrors();
  await h.stop();
}

console.log("openpets.simple-timer (Temporizador único v3.0.0) tests passed.");
