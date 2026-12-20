import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  clearPluginErrorNotices,
  dismissPluginErrorNotice,
  formatPluginErrorInSpanish,
  listPluginErrorNotices,
  recordPluginErrorNotice,
  subscribePluginErrorNotices,
} from "../../src/plugins/plugin-error-notices.js";

afterEach(() => {
  clearPluginErrorNotices();
});

test("formatPluginErrorInSpanish translates Spotify HTTP 403 Premium errors clearly in Spanish", () => {
  const formatted = formatPluginErrorInSpanish(
    "openpets.spotify-buddy",
    "Spotify Buddy",
    "Spotify API error 403: Player command failed: Premium required",
  );
  assert.match(formatted.title, /Spotify.*403/i);
  assert.match(formatted.message, /Spotify Premium/i);
  assert.match(formatted.message, /403/);
});

test("formatPluginErrorInSpanish translates 401, 429, timeout, and network errors and strips file paths", () => {
  assert.match(formatPluginErrorInSpanish("p", "MiPlugin", "HTTP 401 Unauthorized").title, /401/);
  assert.match(formatPluginErrorInSpanish("p", "MiPlugin", "HTTP 429 Too Many Requests").title, /429/);
  assert.match(formatPluginErrorInSpanish("p", "MiPlugin", "Plugin command timed out").title, /Tiempo de espera/i);
  assert.match(formatPluginErrorInSpanish("p", "MiPlugin", "fetch failed ECONNREFUSED").title, /Sin conexión/i);

  const leaky = formatPluginErrorInSpanish("p", "MiPlugin", "ENOENT C:\\Users\\secret\\file.txt");
  assert.equal(leaky.technicalDetail, undefined);
});

test("recordPluginErrorNotice notifies listeners, deduplicates rapid repeats, and supports dismiss", () => {
  const seen: string[] = [];
  const unsub = subscribePluginErrorNotices((notice) => seen.push(notice.id));
  try {
    const first = recordPluginErrorNotice({
      pluginId: "openpets.spotify-buddy",
      pluginName: "Spotify Buddy",
      rawError: "HTTP 403 Premium required",
      now: 10_000,
    });
    const dup = recordPluginErrorNotice({
      pluginId: "openpets.spotify-buddy",
      pluginName: "Spotify Buddy",
      rawError: "HTTP 403 Premium required",
      now: 11_000,
    });
    assert.equal(dup.id, first.id);
    assert.equal(seen.length, 1);
    assert.equal(listPluginErrorNotices().length, 1);

    const remaining = dismissPluginErrorNotice(first.id);
    assert.equal(remaining.length, 0);
  } finally {
    unsub();
  }
});
