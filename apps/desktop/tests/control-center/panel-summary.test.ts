import assert from "node:assert/strict";
import test from "node:test";

import { probeBrainConnection } from "../../src/control-center/control-center-panel-ipc.js";
import {
  normalizeControlCenterRoute,
  normalizeControlCenterRouteTarget,
} from "../../src/control-center/control-center-route.js";
import {
  buildCompanionActivityList,
  buildReactionMix,
  resolveLatestActivityTimestamp,
  resolveMostActiveCompanion,
  summarizeRecentConversations,
} from "../../src/renderer/src/panel/panel-helpers.js";
import type { PluginPlatformSettings } from "../../src/state/plugin-platform-settings.js";

function basePlatformSettings(overrides: Partial<PluginPlatformSettings> = {}): PluginPlatformSettings {
  return {
    version: 1,
    allowPluginAudio: true,
    allowDynamicSpeech: true,
    allowPluginVoice: false,
    allowMicrophone: false,
    quietHours: { enabled: false, start: "22:00", end: "07:00" },
    profiles: {},
    quarantinedProfiles: {},
    selections: { text: null, stt: null, tts: null },
    ...overrides,
  };
}

test("Control Center defaults to dashboard route and supports assistant history tab", () => {
  assert.equal(normalizeControlCenterRoute(undefined), "dashboard");
  assert.equal(normalizeControlCenterRoute("unknown-route"), "dashboard");
  assert.deepEqual(normalizeControlCenterRouteTarget(null), { route: "dashboard" });
  assert.deepEqual(
    normalizeControlCenterRouteTarget({ route: "assistant", assistantTab: "history" }),
    { route: "assistant", assistantTab: "history" },
  );
});

test("probeBrainConnection reports Strata connected, disconnected, and unconfigured states", async () => {
  const unconfigured = await probeBrainConnection(basePlatformSettings());
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.connected, false);

  const strataSettings = basePlatformSettings({
    selections: { text: "strata", stt: null, tts: null },
    profiles: {
      strata: {
        id: "strata",
        label: "Strata",
        adapter: "openai-compatible-text",
        model: "inkling-2-mini-sq-15",
        baseUrl: "http://192.168.1.50:8080/v1",
      },
    },
  });

  let requestedUrl = "";
  const connected = await probeBrainConnection(strataSettings, async (input) => {
    requestedUrl = String(input);
    return Response.json({ data: [{ id: "inkling-2-mini-sq-15" }] }, { status: 200 });
  });
  assert.equal(requestedUrl, "http://192.168.1.50:8080/v1/models");
  assert.equal(connected.configured, true);
  assert.equal(connected.connected, true);
  assert.equal(connected.model, "inkling-2-mini-sq-15");

  const disconnected = await probeBrainConnection(strataSettings, async () => {
    throw new Error("ECONNREFUSED");
  });
  assert.equal(disconnected.configured, true);
  assert.equal(disconnected.connected, false);
  assert.match(disconnected.error ?? "", /ECONNREFUSED/);
});

test("panel helpers compute reaction mix, active companion, and recent conversations", () => {
  const mix = buildReactionMix({ waving: 3, thinking: 7, idle: 0 });
  assert.equal(mix.length, 2);
  assert.equal(mix[0]?.key, "thinking");
  assert.equal(mix[0]?.count, 7);
  assert.equal(mix[1]?.key, "waving");

  const names = new Map([
    ["chibi-cat-motion", "Chibi"],
    ["hoodie-cat-motion", "Hoodie Cat"],
  ]);
  const top = resolveMostActiveCompanion({ "hoodie-cat-motion": 2, "chibi-cat-motion": 9 }, names, "Chibi");
  assert.deepEqual(top, { name: "Chibi", count: 9 });

  const bars = buildCompanionActivityList({ "hoodie-cat-motion": 2, "chibi-cat-motion": 9 }, names);
  assert.equal(bars[0]?.name, "Chibi");
  assert.equal(bars[0]?.percent, 100);

  const conversations = summarizeRecentConversations([
    { id: "1", conversationId: "c1", turnId: "t1", role: "user", text: "Hola Chibi", createdAt: 1000 },
    { id: "2", conversationId: "c1", turnId: "t1", role: "assistant", text: "¡Hola! ¿Qué tal?", createdAt: 1500 },
    { id: "3", conversationId: "c2", turnId: "t2", role: "user", text: "¿Cómo va el disco?", createdAt: 5000 },
    { id: "4", conversationId: "c2", turnId: "t2", role: "assistant", text: "Todo limpio por aquí.", createdAt: 5500 },
  ], 4);

  assert.equal(conversations.length, 2);
  assert.equal(conversations[0]?.conversationId, "c2");
  assert.equal(conversations[0]?.userPreview, "¿Cómo va el disco?");
  assert.equal(conversations[0]?.assistantPreview, "Todo limpio por aquí.");
  assert.equal(conversations[0]?.messageCount, 2);

  const latest = resolveLatestActivityTimestamp(
    {
      appVersion: "5.0.0",
      activity: { messagesSent: 0, reactionsSent: 10, reactionCounts: {}, perPetActivityCounts: {}, lastActivityAt: 3000 },
      brain: { configured: true, label: "Strata", connected: true },
    },
    conversations,
  );
  assert.equal(latest, 5500);
});
