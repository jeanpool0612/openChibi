import assert from "node:assert/strict";
import test from "node:test";

import {
  createRendererRecoveryBudget,
  isPetWindowDiagnosticsEnabled,
  resolvePetAlwaysOnTopLevel,
  setPetWindowDiagnosticsEnabled,
  shouldResetAlwaysOnTopBeforeReassert,
} from "../../src/pets/pet-window-diagnostics.js";
import { validatePreferencePatch } from "../../src/state/preference-patch.js";
import { normalizePreferences } from "../../src/state/state-normalization.js";

test("resolvePetAlwaysOnTopLevel uses screen-saver on Windows and Linux without toggling off first", () => {
  assert.equal(resolvePetAlwaysOnTopLevel("win32"), "screen-saver");
  assert.equal(resolvePetAlwaysOnTopLevel("linux"), "screen-saver");
  assert.equal(resolvePetAlwaysOnTopLevel("darwin"), "floating");
  assert.equal(shouldResetAlwaysOnTopBeforeReassert("win32"), false);
  assert.equal(shouldResetAlwaysOnTopBeforeReassert("linux"), false);
  assert.equal(shouldResetAlwaysOnTopBeforeReassert("darwin"), false);
});

test("createRendererRecoveryBudget applies exponential backoff and caps crash loops", () => {
  const budget = createRendererRecoveryBudget({
    maxAttempts: 3,
    windowMs: 60_000,
    baseDelayMs: 400,
  });

  assert.equal(budget.recordFailure(1_000), 400);
  assert.equal(budget.recordFailure(2_000), 800);
  assert.equal(budget.recordFailure(3_000), 1_600);
  // Budget exhausted within 60s window
  assert.equal(budget.recordFailure(4_000), null);
  // Once window expires, budget recovers
  assert.equal(budget.recordFailure(70_000), 400);

  budget.reset();
  assert.equal(budget.recordFailure(71_000), 400);
});

test("petWindowDiagnosticsEnabled toggles cleanly and respects env override", () => {
  const prevEnv = process.env.OPENPETS_PET_DIAGNOSTICS;
  try {
    delete process.env.OPENPETS_PET_DIAGNOSTICS;
    setPetWindowDiagnosticsEnabled(false);
    assert.equal(isPetWindowDiagnosticsEnabled(), false);

    setPetWindowDiagnosticsEnabled(true);
    assert.equal(isPetWindowDiagnosticsEnabled(), true);

    setPetWindowDiagnosticsEnabled(false);
    assert.equal(isPetWindowDiagnosticsEnabled(), false);

    process.env.OPENPETS_PET_DIAGNOSTICS = "1";
    assert.equal(isPetWindowDiagnosticsEnabled(), true);
  } finally {
    setPetWindowDiagnosticsEnabled(false);
    if (prevEnv === undefined) delete process.env.OPENPETS_PET_DIAGNOSTICS;
    else process.env.OPENPETS_PET_DIAGNOSTICS = prevEnv;
  }
});

test("petWindowDiagnosticsEnabled preference validates and normalizes safely", () => {
  assert.equal(normalizePreferences({}).petWindowDiagnosticsEnabled, false);
  assert.equal(normalizePreferences({ petWindowDiagnosticsEnabled: true }).petWindowDiagnosticsEnabled, true);
  assert.deepEqual(validatePreferencePatch({ petWindowDiagnosticsEnabled: true }), {
    petWindowDiagnosticsEnabled: true,
  });
  assert.throws(
    () => validatePreferencePatch({ petWindowDiagnosticsEnabled: "yes" }),
    /pet-window-diagnostics-enabled/i,
  );
});
