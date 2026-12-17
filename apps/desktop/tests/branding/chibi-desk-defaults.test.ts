import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { defaultPetAssistantPersonality } from "../../src/assistant/pet-assistant-personality.js";
import {
  getCatalogInsightsSummary,
  recordCatalogPetView,
  setCatalogPetDeviceHeart,
} from "../../src/pets/pet-catalog-insights.js";
import {
  defaultAutoUpdateApp,
  defaultAutoUpdatePets,
  defaultAutoUpdatePlugins,
} from "../../src/state/app-state-core.js";
import { createDefaultState, normalizePreferences } from "../../src/state/state-normalization.js";
import { AnnouncementsService } from "../../src/updates/announcements-service.js";

test("Chibi Desk defaults to Spanish UI, Spanish Chibi personality, and auto-updates disabled", () => {
  const fresh = createDefaultState();
  assert.equal(fresh.preferences.locale, "es-419");
  assert.equal(defaultAutoUpdateApp, false);
  assert.equal(defaultAutoUpdatePlugins, false);
  assert.equal(defaultAutoUpdatePets, false);
  assert.equal(fresh.preferences.autoUpdateApp, false);
  assert.equal(fresh.preferences.autoUpdatePlugins, false);
  assert.equal(fresh.preferences.autoUpdatePets, false);

  const normalized = normalizePreferences({});
  assert.equal(normalized.locale, "es-419");
  assert.equal(normalized.autoUpdateApp, false);
  assert.equal(normalized.autoUpdatePlugins, false);
  assert.equal(normalized.autoUpdatePets, false);

  assert.equal(defaultPetAssistantPersonality.petName, "Chibi");
  assert.equal(defaultPetAssistantPersonality.ownerAddress, "tú");
  assert.equal(defaultPetAssistantPersonality.responseLength, "concise");
  assert.match(defaultPetAssistantPersonality.style, /español de España/i);
});

test("upstream OpenPets announcements feed stays silent when remoteFeedEnabled is false", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "chibi-desk-announcements-"));
  let fetchCalls = 0;
  try {
    const service = new AnnouncementsService({
      userData: tempDir,
      version: "0.1.0",
      preview: false,
      remoteFeedEnabled: false,
      openExternal: async () => undefined,
      log: () => undefined,
      fetch: (async () => {
        fetchCalls += 1;
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });

    const snapshot = await service.refreshNow();
    assert.equal(fetchCalls, 0);
    assert.equal(snapshot.modal, null);
    assert.equal(snapshot.banner, null);
    assert.deepEqual(snapshot.feed, []);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("upstream OpenPets catalog insights telemetry is disabled by default", async () => {
  assert.deepEqual(await getCatalogInsightsSummary(), { available: false, items: {} });
  assert.equal(await recordCatalogPetView("hoodie-cat-motion"), false);
  assert.deepEqual(
    await setCatalogPetDeviceHeart("hoodie-cat-motion", "1234567890abcdef1234", true),
    { synced: false },
  );
});
