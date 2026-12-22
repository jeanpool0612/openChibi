import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ALWAYS_DISABLED_LEGACY_PLUGINS,
  CHIBI_MODES,
  CHIBI_MODES_LIST,
  computeModePluginChanges,
  defaultChibiMode,
  normalizeChibiMode,
  shouldAllowPluginAlertInMode,
  UNIFIED_TIMER_PLUGIN_ID,
  UNIFIED_WELLNESS_PLUGIN_ID,
  FORTUNE_COOKIE_PLUGIN_ID,
  REMINDERS_PLUGIN_ID,
  type ModePluginStateEntry,
} from "../../src/modes/chibi-modes-contract.js";
import { createPetIconCloudMarkup } from "../../src/pets/pet-icon-cloud.js";
import { normalizePreferences } from "../../src/state/state-normalization.js";
import { validatePreferencePatch } from "../../src/state/preference-patch.js";

describe("Chibi modes contract (Fase 1)", () => {
  const sampleInstalled: readonly ModePluginStateEntry[] = [
    { id: UNIFIED_WELLNESS_PLUGIN_ID, enabled: true },
    { id: UNIFIED_TIMER_PLUGIN_ID, enabled: true },
    { id: FORTUNE_COOKIE_PLUGIN_ID, enabled: true },
    { id: REMINDERS_PLUGIN_ID, enabled: true },
    { id: "openpets.anxiety-aid-tools", enabled: true },
    { id: "openpets.launch-buddy", enabled: true },
    { id: "openpets.calendar-airmail", enabled: true },
    { id: "openpets.water-reminder", enabled: true },
    { id: "openpets.focus-buddy", enabled: true },
  ];

  it("defaults to normal mode and normalizes persisted preferences", () => {
    assert.equal(defaultChibiMode, "normal");
    assert.equal(normalizeChibiMode("invalid"), "normal");
    assert.equal(normalizeChibiMode("study"), "study");

    const normalized = normalizePreferences({ activeMode: "game", modeHidePetInQuietModes: true });
    assert.equal(normalized.activeMode, "game");
    assert.equal(normalized.modeHidePetInQuietModes, true);

    const patched = validatePreferencePatch({ activeMode: "focus", modeHidePetInQuietModes: false });
    assert.equal(patched.activeMode, "focus");
    assert.equal(patched.modeHidePetInQuietModes, false);
    assert.throws(() => validatePreferencePatch({ activeMode: "bogus" }));
  });

  it("always disables calendar-airmail and legacy superseded plugins in every mode", () => {
    for (const mode of CHIBI_MODES_LIST) {
      const changes = computeModePluginChanges(mode.id, sampleInstalled);
      for (const legacyId of ALWAYS_DISABLED_LEGACY_PLUGINS) {
        const change = changes.find((entry) => entry.id === legacyId);
        assert.ok(change, `${legacyId} must be disabled in mode ${mode.id}`);
        assert.equal(change.enabled, false);
      }
    }
  });

  it("applies Concentración and Estudio plugin rules and timer presets", () => {
    assert.equal(CHIBI_MODES.focus.timerPreset, "countdown");
    assert.equal(CHIBI_MODES.study.timerPreset, "pomodoro");

    const disabledBase: readonly ModePluginStateEntry[] = [
      { id: UNIFIED_WELLNESS_PLUGIN_ID, enabled: false },
      { id: UNIFIED_TIMER_PLUGIN_ID, enabled: false },
      { id: FORTUNE_COOKIE_PLUGIN_ID, enabled: true },
    ];
    for (const modeId of ["focus", "study"] as const) {
      const changes = computeModePluginChanges(modeId, disabledBase);
      assert.deepEqual(changes, [
        { id: UNIFIED_WELLNESS_PLUGIN_ID, enabled: true },
        { id: UNIFIED_TIMER_PLUGIN_ID, enabled: true },
        { id: FORTUNE_COOKIE_PLUGIN_ID, enabled: false },
      ]);
      assert.equal(shouldAllowPluginAlertInMode(modeId, UNIFIED_TIMER_PLUGIN_ID), true);
      assert.equal(shouldAllowPluginAlertInMode(modeId, UNIFIED_WELLNESS_PLUGIN_ID), true);
      assert.equal(shouldAllowPluginAlertInMode(modeId, FORTUNE_COOKIE_PLUGIN_ID), false);
      assert.equal(shouldAllowPluginAlertInMode(modeId, "openpets.system-resources"), false);
    }
  });

  it("keeps Chibi still and allows only water alerts in Juego and Series modes", () => {
    for (const modeId of ["game", "media"] as const) {
      assert.equal(CHIBI_MODES[modeId].petStill, true);
      assert.equal(CHIBI_MODES[modeId].hidePetOptional, true);

      const changes = computeModePluginChanges(modeId, sampleInstalled);
      assert.ok(changes.some((c) => c.id === FORTUNE_COOKIE_PLUGIN_ID && c.enabled === false));
      assert.ok(changes.some((c) => c.id === REMINDERS_PLUGIN_ID && c.enabled === false));
      assert.equal(shouldAllowPluginAlertInMode(modeId, UNIFIED_WELLNESS_PLUGIN_ID), true);
      assert.equal(shouldAllowPluginAlertInMode(modeId, UNIFIED_TIMER_PLUGIN_ID), false);
      assert.equal(shouldAllowPluginAlertInMode(modeId, FORTUNE_COOKIE_PLUGIN_ID), false);
    }
  });

  it("restores saved normal-mode plugin states when returning to normal", () => {
    const saved = {
      [FORTUNE_COOKIE_PLUGIN_ID]: true,
      [REMINDERS_PLUGIN_ID]: false,
    };
    const afterGame: readonly ModePluginStateEntry[] = [
      { id: FORTUNE_COOKIE_PLUGIN_ID, enabled: false },
      { id: REMINDERS_PLUGIN_ID, enabled: true },
      { id: UNIFIED_WELLNESS_PLUGIN_ID, enabled: true },
    ];
    const changes = computeModePluginChanges("normal", afterGame, saved);
    assert.deepEqual(changes, [
      { id: FORTUNE_COOKIE_PLUGIN_ID, enabled: true },
      { id: REMINDERS_PLUGIN_ID, enabled: false },
    ]);
  });

  it("renders text-free SVG cloud icons for every mode plus thirsty, timer and greeting", () => {
    for (const mode of CHIBI_MODES_LIST) {
      const markup = createPetIconCloudMarkup(mode.cloudIcon, {});
      assert.ok(markup.includes(`is-cloud-${mode.cloudIcon}`));
      assert.ok(markup.includes("<svg"));
    }
    assert.ok(createPetIconCloudMarkup("thirsty", {}).includes("is-cloud-thirsty"));
    assert.ok(createPetIconCloudMarkup("timer", {}).includes("is-cloud-timer"));
    const greetingMarkup = createPetIconCloudMarkup("greeting", {});
    assert.ok(greetingMarkup.includes("is-cloud-greeting"));
    assert.ok(greetingMarkup.includes("<svg"));
  });

  it("gates reminders notifications, audio and bubbles according to active mode (Fase 4)", () => {
    for (const kind of ["bubble", "notify", "toast"] as const) {
      assert.equal(shouldAllowPluginAlertInMode("normal", REMINDERS_PLUGIN_ID, { kind }), true);
      assert.equal(shouldAllowPluginAlertInMode("focus", REMINDERS_PLUGIN_ID, { kind }), false);
      assert.equal(shouldAllowPluginAlertInMode("study", REMINDERS_PLUGIN_ID, { kind }), false);
      assert.equal(shouldAllowPluginAlertInMode("game", REMINDERS_PLUGIN_ID, { kind }), false);
      assert.equal(shouldAllowPluginAlertInMode("media", REMINDERS_PLUGIN_ID, { kind }), false);
    }
    assert.equal(shouldAllowPluginAlertInMode("normal", "openpets.launch-buddy", { kind: "bubble" }), true);
    assert.equal(shouldAllowPluginAlertInMode("game", "openpets.launch-buddy", { kind: "bubble" }), false);
  });
});
