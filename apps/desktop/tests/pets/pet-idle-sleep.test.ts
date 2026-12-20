import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { validatePetPackageMetadata } from "@open-pets/pet-format/package";
import { createPetIconCloudMarkup, resolvePetCloudIcon } from "../../src/pets/pet-icon-cloud.js";
import {
  createIdleSleepController,
  IDLE_SLEEP_DISMISS_TOKEN,
  isRoutineBackgroundBubblePluginId,
  isTimerOrFocusPluginId,
} from "../../src/pets/pet-idle-sleep.js";
import { localizePluginCapabilityResult } from "../../src/assistant/pet-assistant-service.js";
import { defaultIdleSleepMinutes, normalizeIdleSleepMinutes } from "../../src/state/app-state-core.js";
import { validatePreferencePatch } from "../../src/state/preference-patch.js";
import { normalizePreferences } from "../../src/state/state-normalization.js";

test("createIdleSleepController enters sleep on threshold, resists jitter, enforces full cooldown after wake, and wakes on activity or events", () => {
  let idleSeconds = 0;
  let thresholdMinutes = 30;
  let blocked = false;
  let enterCount = 0;
  let nowMs = 1_000_000;
  const exitReasons: string[] = [];
  const scheduledCadences: number[] = [];

  const controller = createIdleSleepController({
    getSystemIdleSeconds: () => idleSeconds,
    getThresholdMinutes: () => thresholdMinutes,
    isBlocked: () => blocked,
    onEnterSleep: () => { enterCount += 1; },
    onExitSleep: (reason) => { exitReasons.push(reason); },
    now: () => nowMs,
    timers: {
      setInterval: (_cb, ms) => {
        scheduledCadences.push(ms);
        return scheduledCadences.length as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval: () => {},
    },
    awakePollMs: 5_000,
    sleepingPollMs: 1_000,
  });

  controller.start();
  assert.equal(controller.isSleeping(), false);
  assert.equal(scheduledCadences.at(-1), 5_000);

  // Blocked by Focus Buddy / assistant / pending alert: must NOT sleep even past threshold
  idleSeconds = 1_900;
  blocked = true;
  controller.evaluateNow();
  assert.equal(controller.isSleeping(), false);
  assert.equal(enterCount, 0);

  // Blocker clears: enters sleep and switches to faster wake-detection poll
  blocked = false;
  controller.evaluateNow();
  assert.equal(controller.isSleeping(), true);
  assert.equal(enterCount, 1);
  assert.equal(scheduledCadences.at(-1), 1_000);

  // Idle time continues climbing and experiences minor 1s OS jitter: stays asleep (no flicker)
  nowMs += 5_000;
  idleSeconds = 1_905;
  controller.evaluateNow();
  assert.equal(controller.isSleeping(), true);
  nowMs += 1_000;
  idleSeconds = 1_904;
  controller.evaluateNow();
  assert.equal(controller.isSleeping(), true);

  // Mouse/keyboard activity resets system idle time -> wakes immediately
  nowMs += 1_000;
  idleSeconds = 0;
  controller.evaluateNow();
  assert.equal(controller.isSleeping(), false);
  assert.deepEqual(exitReasons, ["user-activity"]);
  assert.equal(scheduledCadences.at(-1), 5_000);

  // Even if idleSeconds is high right after wake, must NOT re-enter sleep until a full threshold passes
  nowMs += 10_000;
  idleSeconds = 1_800;
  controller.evaluateNow();
  assert.equal(controller.isSleeping(), false);

  // Once a full inactivity period (30 min) passes after waking, re-enters sleep cleanly
  nowMs += 30 * 60 * 1_000;
  controller.evaluateNow();
  assert.equal(controller.isSleeping(), true);
  controller.wake("pet-click");
  assert.equal(controller.isSleeping(), false);
  assert.deepEqual(exitReasons, ["user-activity", "pet-click"]);

  // Re-enter sleep after full cooldown and disable ("Never" = 0) -> wakes immediately
  nowMs += 30 * 60 * 1_000;
  idleSeconds = 1_800;
  controller.evaluateNow();
  assert.equal(controller.isSleeping(), true);
  thresholdMinutes = 0;
  controller.refreshConfig();
  assert.equal(controller.isSleeping(), false);
  assert.deepEqual(exitReasons, ["user-activity", "pet-click", "disabled"]);

  controller.stop();
});

test("routine ambient plugins do not disturb idle sleep and Virtual Pet moods localize to Spanish", () => {
  assert.equal(isRoutineBackgroundBubblePluginId("openpets.system-resources"), true);
  assert.equal(isRoutineBackgroundBubblePluginId("openpets.virtual-pet"), true);
  assert.equal(isRoutineBackgroundBubblePluginId("openpets.focus-buddy"), false);

  const localized = localizePluginCapabilityResult("virtual-pet.status", {
    ok: true,
    action: "status",
    mood: "content",
  });
  assert.equal(localized.mood, "contento");
  assert.equal(localized.action, "estado");
});

test("idleSleepMinutes preference defaults to 30 and validates allowed options", () => {
  assert.equal(defaultIdleSleepMinutes, 30);
  assert.equal(normalizePreferences({}).idleSleepMinutes, 30);
  for (const valid of [10, 15, 30, 60, 0] as const) {
    assert.equal(normalizeIdleSleepMinutes(valid), valid);
    assert.deepEqual(validatePreferencePatch({ idleSleepMinutes: valid }), { idleSleepMinutes: valid });
  }
  assert.equal(normalizeIdleSleepMinutes(45), 30);
  assert.throws(() => validatePreferencePatch({ idleSleepMinutes: 45 }), /idle sleep minutes/i);
  assert.throws(() => validatePreferencePatch({ idleSleepMinutes: "30" }), /idle sleep minutes/i);
});

test("sleep Zzz icon cloud renders cleanly even when speech bubbles are disabled", () => {
  assert.equal(isTimerOrFocusPluginId("focus-buddy"), true);
  assert.equal(isTimerOrFocusPluginId("pomodoro-timer"), true);
  assert.equal(isTimerOrFocusPluginId("system-resources"), false);

  assert.equal(resolvePetCloudIcon({ cloudIcon: "sleep" }, null, false), "sleep");
  const cloudHtml = createPetIconCloudMarkup("sleep", { dismissToken: IDLE_SLEEP_DISMISS_TOKEN });
  assert.match(cloudHtml, /is-cloud-sleep/);
  assert.match(cloudHtml, /cloud-zzz-1/);
  assert.match(cloudHtml, /data-dismiss-token="chibi:idle-sleep-wake"/);
});

test("bundled chibi-cat pet.json defines valid resting intro, loop, and outro clips", async () => {
  const manifestPath = resolve(process.cwd(), "assets", "chibi-cat", "pet.json");
  const raw = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  const pkg = validatePetPackageMetadata(raw, "chibi-cat-motion");
  assert.equal(pkg.format, "motion");
  const resting = pkg.metadata.animations.resting;
  assert.ok(resting && resting.play === "loop");
  assert.equal(resting.intro, "resting-enter");
  assert.equal(resting.loop, "resting");
  assert.equal(resting.outro, "resting-exit");
  assert.ok(pkg.metadata.clips["resting-enter"]);
  assert.ok(pkg.metadata.clips.resting);
  assert.ok(pkg.metadata.clips["resting-exit"]);
});
