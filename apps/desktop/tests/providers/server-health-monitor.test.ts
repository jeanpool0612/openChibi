import assert from "node:assert/strict";
import { test } from "node:test";

import { probeBrainConnection } from "../../src/control-center/control-center-panel-ipc.js";
import { createServerHealthMonitor } from "../../src/providers/server-health-monitor.js";
import { defaultPluginPlatformSettings, type PluginPlatformSettings } from "../../src/state/plugin-platform-settings.js";

function settingsWithStrata(baseUrl = "http://192.168.1.50:8080/v1", secretRef?: string): PluginPlatformSettings {
  return {
    ...defaultPluginPlatformSettings,
    profiles: {
      strata: {
        id: "strata",
        label: "Strata",
        adapter: "openai-compatible-text",
        baseUrl,
        model: "inkling-2-mini-sq-15",
        ...(secretRef ? { secretRef } : {}),
      },
    },
    selections: {
      text: "strata",
      stt: null,
      tts: null,
    },
  };
}

test("server health monitor emits alert once when going offline and success once on recovery", async () => {
  let serverOnline = true;
  const alerts: Array<{ kind: "alert" | "success"; status: string }> = [];

  const fetchImpl: typeof fetch = async () => {
    if (!serverOnline) throw new Error("ECONNREFUSED");
    return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
  };

  const monitor = createServerHealthMonitor({
    getSettings: () => settingsWithStrata(),
    getSecret: async () => undefined,
    fetchImpl,
    intervalMs: 60_000,
    onCloudAlert: (kind, snap) => {
      alerts.push({ kind, status: snap.status });
    },
  });

  // 1) Initial healthy check should NOT spam a success cloud.
  const first = await monitor.checkNow();
  assert.equal(first.status, "online");
  assert.equal(alerts.length, 0);

  // 2) Server goes offline -> single alert cloud (⚠).
  serverOnline = false;
  const second = await monitor.checkNow();
  assert.equal(second.status, "offline");
  assert.deepEqual(alerts, [{ kind: "alert", status: "offline" }]);

  // 3) Still offline -> must NOT repeat the alert cloud.
  await monitor.checkNow();
  assert.equal(alerts.length, 1);

  // 4) Server recovers -> single success cloud (✓).
  serverOnline = true;
  const fourth = await monitor.checkNow();
  assert.equal(fourth.status, "online");
  assert.deepEqual(alerts, [
    { kind: "alert", status: "offline" },
    { kind: "success", status: "online" },
  ]);

  // 5) Still online -> must NOT repeat the success cloud.
  await monitor.checkNow();
  assert.equal(alerts.length, 2);
});

test("probeBrainConnection does not report HTTP 401/403 as connected", async () => {
  const fetchImpl: typeof fetch = async () => new Response("Unauthorized", { status: 401 });
  const result = await probeBrainConnection(settingsWithStrata("http://100.64.0.10:8080/v1"), fetchImpl);
  assert.equal(result.configured, true);
  assert.equal(result.connected, false);
  assert.match(result.error ?? "", /401/);
});
