import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  CLIPBOARD_HISTORY_MAX_ITEMS,
  recordClipboardText,
} from "../../src/clipboard/clipboard-history-contract.js";
import { ClipboardHistoryService } from "../../src/clipboard/clipboard-history-service.js";

describe("Clipboard History (Fase 4)", () => {
  it("keeps at most 20 items and automatically evicts the oldest entry", () => {
    let items = recordClipboardText([], "clip-1", { now: 1 });
    for (let i = 2; i <= 25; i += 1) {
      items = recordClipboardText(items, `clip-${i}`, { now: i });
    }
    assert.equal(items.length, CLIPBOARD_HISTORY_MAX_ITEMS);
    assert.equal(items[0]?.text, "clip-25");
    assert.equal(items.at(-1)?.text, "clip-6");
    assert.equal(items.some((entry) => entry.text === "clip-5"), false);
  });

  it("deduplicates repeated copies by moving them to the top and ignores whitespace", () => {
    let items = recordClipboardText([], "hola", { now: 1 });
    items = recordClipboardText(items, "mundo", { now: 2 });
    items = recordClipboardText(items, "   \n\t  ", { now: 3 });
    assert.equal(items.length, 2);
    items = recordClipboardText(items, "hola", { now: 4 });
    assert.equal(items.length, 2);
    assert.equal(items[0]?.text, "hola");
    assert.equal(items[0]?.copiedAt, 4);
  });

  it("polls, pauses without capturing paused copies, re-copies, persists, and clears", () => {
    const dir = mkdtempSync(join(tmpdir(), "chibi-clipboard-"));
    const storagePath = join(dir, "clipboard-history.json");
    try {
      let osClipboard = "";
      let clock = 100;
      const emitted: number[] = [];
      const service = new ClipboardHistoryService({
        clipboard: {
          readText: () => osClipboard,
          writeText: (text) => { osClipboard = text; },
        },
        storagePath,
        now: () => ++clock,
        onSnapshotChanged: (snap) => emitted.push(snap.items.length),
      });

      osClipboard = "primera copia";
      assert.equal(service.pollOnce(), true);
      osClipboard = "segunda copia";
      assert.equal(service.pollOnce(), true);
      assert.equal(service.getSnapshot().items.length, 2);
      assert.equal(service.getSnapshot().items[0]?.text, "segunda copia");

      // Pause: copies while paused must NOT be saved, even after resuming.
      service.setPaused(true);
      osClipboard = "secreto mientras pausado";
      assert.equal(service.pollOnce(), false);
      service.setPaused(false);
      assert.equal(service.pollOnce(), false);
      assert.equal(service.getSnapshot().items.some((i) => i.text.includes("secreto")), false);

      // Copy first item back to OS clipboard.
      const firstId = service.getSnapshot().items[1]!.id;
      service.copyItem(firstId);
      assert.equal(osClipboard, "primera copia");
      assert.equal(service.getSnapshot().items[0]?.text, "primera copia");

      // Reload from disk verifies persistence.
      const reloaded = new ClipboardHistoryService({
        clipboard: {
          readText: () => osClipboard,
          writeText: (text) => { osClipboard = text; },
        },
        storagePath,
      });
      assert.equal(reloaded.getSnapshot().items.length, 2);
      assert.equal(reloaded.getSnapshot().items[0]?.text, "primera copia");

      // Clear history empties everything.
      service.clearHistory();
      assert.equal(service.getSnapshot().items.length, 0);
      assert.ok(emitted.length >= 4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
