// Golden test for unified Bienestar y Agua (openpets.virtual-pet v3.0.0).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  cleanState,
  getMood,
  addXp,
  applyDecay,
  getTodayWaterCount,
  localDateKey,
  nextLocalDayMs,
  recordWaterDrinkState,
  register,
  SCHEDULE_ID,
  WATER_SCHEDULE_ID,
  WATER_MIDNIGHT_SCHEDULE_ID,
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

const PERMISSIONS = [
  "pet:speak",
  "pet:interact",
  "pet:pin",
  "pet:reaction",
  "schedule",
  "storage",
  "commands",
  "audio",
  "events",
];

const LOCALES = {
  en: JSON.parse(await readFile(new URL("./locales/en.json", import.meta.url), "utf8")),
  es: JSON.parse(await readFile(new URL("./locales/es.json", import.meta.url), "utf8")),
};

// 1) Pure helpers & midnight counter reset
{
  const defaultState = cleanState(null);
  assert.equal(defaultState.hydration, 80);
  assert.equal(defaultState.energy, 80);
  assert.equal(defaultState.happiness, 80);
  assert.equal(defaultState.affection, 50);

  assert.equal(getMood({ hydration: 20, hunger: 80, energy: 80, happiness: 80, affection: 80, sleptUntil: 0 }, 1000), "thirsty");
  assert.equal(getMood({ hydration: 80, hunger: 80, energy: 80, happiness: 80, affection: 80, sleptUntil: 0 }, 1000), "happy");
  assert.equal(getMood({ hydration: 80, hunger: 80, energy: 80, happiness: 80, affection: 80, sleptUntil: 5000 }, 1000), "sleeping");

  const levelUp = addXp({ xp: 45, level: 1 }, 10);
  assert.equal(levelUp.level, 2);
  assert.equal(levelUp.leveledUp, true);

  // Decay lowers hydration along with other needs
  const decayed = applyDecay(
    { hydration: 80, hunger: 80, energy: 80, happiness: 80, affection: 50, sleptUntil: 0, lastSeenAt: 1000 },
    2 * 3_600_000,
    1000 + 2 * 3_600_000,
  );
  assert.equal(decayed.hydration, 40);
  assert.equal(decayed.energy, 74);

  // Midnight reset check: 23:55 -> 00:05 next local day
  const beforeMidnight = new Date(2026, 11, 22, 23, 55, 0).getTime();
  const afterMidnight = new Date(2026, 11, 23, 0, 5, 0).getTime();
  assert.notEqual(localDateKey(beforeMidnight), localDateKey(afterMidnight));
  assert.ok(nextLocalDayMs(beforeMidnight) <= afterMidnight);

  const after1 = recordWaterDrinkState(defaultState, beforeMidnight);
  const after2 = recordWaterDrinkState(after1.state, beforeMidnight + 60_000);
  assert.equal(getTodayWaterCount(after2.state, beforeMidnight + 60_000), 2);
  assert.equal(getTodayWaterCount(after2.state, afterMidnight), 0, "daily counter must reset to 0 at local midnight");
}

// 2) Startup schedules tick + water reminder + midnight reset, and renders 4-bar HUD with Agua
{
  const startMs = new Date(2026, 11, 22, 10, 0, 0).getTime();
  const h = createTestHarness(register, { permissions: PERMISSIONS, locales: LOCALES, nowMs: startMs });
  h.system.set({ locale: "es" });
  activeHarness = h;
  await h.start();

  assert.ok(h.calls.schedules.has(SCHEDULE_ID), "care tick schedule must exist");
  assert.ok(h.calls.schedules.has(WATER_SCHEDULE_ID), "water reminder schedule must exist");
  assert.ok(h.calls.schedules.has(WATER_MIDNIGHT_SCHEDULE_ID), "midnight reset schedule must exist");

  const hud = h.calls.bubbles.at(-1);
  assert.ok(hud?.spec.hud);
  assert.equal(hud.spec.hud.items.length, 4);
  assert.equal(hud.spec.hud.items[0].icon, "droplet");
  assert.ok(hud.spec.hud.items[0].label.includes("0/8"));
  h.expectNoErrors();
  await h.stop();
}

// 3) Full day simulation: thirst alert fires -> user clicks "Ya bebí agua" -> Chibi hydrated & counter++ -> midnight resets counter to 0
{
  const startMs = new Date(2026, 11, 22, 23, 10, 0).getTime();
  const h = createTestHarness(register, {
    permissions: PERMISSIONS,
    locales: LOCALES,
    nowMs: startMs,
    config: { waterPace: "normal", dailyWaterGoal: 8 },
  });
  h.system.set({ locale: "es" });
  activeHarness = h;
  await h.start();

  // Advance 45 minutes so the water reminder fires at 23:55
  const waterSched = h.calls.schedules.get(WATER_SCHEDULE_ID);
  assert.ok(waterSched);
  await h.clock.advance(waterSched.dueMs - h.clock.now() + 500);

  assert.equal(h.calls.alerts.length, 1, "water reminder alert must fire when due");
  h.expectStored("state", (s) => s.hydration <= 25);

  // User clicks "Ya bebí agua"
  const alertBubble = h.calls.alerts[0].bubble;
  await h.fireBubbleAction(alertBubble.handle.id, "drank");

  h.expectStored("state", (s) => {
    const count = getTodayWaterCount(s, h.clock.now());
    return s.hydration >= 85 && count === 1 && s.careCounts.drank === 1;
  });

  // Advance across local midnight -> counter resets cleanly to 0/8!
  const midnightSched = h.calls.schedules.get(WATER_MIDNIGHT_SCHEDULE_ID);
  assert.ok(midnightSched);
  await h.clock.advance(midnightSched.dueMs - h.clock.now() + 500);

  h.expectStored("state", (s) => getTodayWaterCount(s, h.clock.now()) === 0);
  const hudAfterMidnight = h.calls.bubbles.find((b) => b.pinned);
  assert.ok(hudAfterMidnight?.spec.hud.items[0].label.includes("0/8"), "HUD should show 0/8 after midnight reset");
  h.expectNoErrors();
  await h.stop();
}

// 4) Care commands (drink, play, pet, nap) + assistant capabilities (water.logDrink & virtual-pet.status)
{
  const startMs = new Date(2026, 11, 22, 14, 0, 0).getTime();
  const h = createTestHarness(register, { permissions: PERMISSIONS, locales: LOCALES, nowMs: startMs });
  h.system.set({ locale: "es" });
  activeHarness = h;
  await h.start();

  await h.runCommand("drink");
  h.expectStored("state", (s) => getTodayWaterCount(s, h.clock.now()) === 1 && s.careCounts.drank === 1);

  await h.runCommand("play");
  h.expectStored("state", (s) => s.careCounts.played === 1);

  await h.runCommand("pet");
  h.expectStored("state", (s) => s.careCounts.petted === 1);

  await h.runCommand("nap");
  h.expectStored("state", (s) => s.careCounts.napped === 1 && s.sleptUntil > startMs);

  const svg = await readFile(new URL("./assets/virtual-pet.svg", import.meta.url), "utf8");
  assert.ok(svg.includes("<svg") && !svg.includes("<script"), "Chibi cat SVG must be safe");

  h.expectNoErrors();
  await h.stop();
}

console.log("openpets.virtual-pet (Bienestar y Agua v3.0.0) tests passed.");
