import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { debug, warn } from "../shared/logger.js";
import {
  CLIPBOARD_HISTORY_MAX_ITEMS,
  formatClipboardPreview,
  normalizeClipboardEntryText,
  recordClipboardText,
  type ClipboardHistoryEntry,
  type ClipboardHistorySnapshot,
} from "./clipboard-history-contract.js";

const execFileAsync = promisify(execFile);

export function isWaylandSession(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): boolean {
  if (platform !== "linux") return false;
  // When Electron is explicitly running on X11 (including WSLg / XWayland fallback),
  // electron.clipboard.readText() works natively without wl-paste (which can flicker focus).
  if (argv.some((arg) => arg === "--ozone-platform=x11")) return false;
  if (argv.some((arg) => arg === "--ozone-platform=wayland")) return true;
  return (env.XDG_SESSION_TYPE ?? "").toLowerCase() === "wayland"
    || (Boolean(env.WAYLAND_DISPLAY?.trim()) && !env.DISPLAY?.trim());
}

export type ClipboardAdapter = {
  readonly readText: () => string;
  readonly writeText: (text: string) => void;
};

export type ClipboardHistoryServiceOptions = {
  readonly clipboard: ClipboardAdapter;
  readonly storagePath?: string;
  readonly pollIntervalMs?: number;
  readonly maxItems?: number;
  readonly now?: () => number;
  readonly enableWaylandFallback?: boolean;
  readonly onSnapshotChanged?: (snapshot: ClipboardHistorySnapshot) => void;
};

type PersistedClipboardHistory = {
  readonly version: 1;
  readonly paused: boolean;
  readonly items: readonly ClipboardHistoryEntry[];
};

const defaultPollIntervalMs = 700;

function sanitizeLoadedEntries(raw: unknown, maxItems: number): ClipboardHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ClipboardHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const text = normalizeClipboardEntryText(typeof rec.text === "string" ? rec.text : "");
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : randomUUID();
    const copiedAt = typeof rec.copiedAt === "number" && Number.isFinite(rec.copiedAt) ? rec.copiedAt : Date.now();
    out.push({
      id,
      text,
      preview: formatClipboardPreview(text),
      copiedAt,
      length: text.length,
      lines: text.split(/\r?\n/).length,
    });
    if (out.length >= maxItems) break;
  }
  return out;
}

export class ClipboardHistoryService {
  private readonly clipboard: ClipboardAdapter;
  private readonly storagePath?: string;
  private readonly pollIntervalMs: number;
  private readonly maxItems: number;
  private readonly now: () => number;
  private readonly onSnapshotChanged?: (snapshot: ClipboardHistorySnapshot) => void;

  private items: readonly ClipboardHistoryEntry[] = [];
  private paused = false;
  private lastObservedText = "";
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private waylandFallbackEnabled: boolean;
  private wlPasteChecked = false;
  private wlPasteAvailable = false;
  private wlPasteInFlight = false;

  constructor(options: ClipboardHistoryServiceOptions) {
    this.clipboard = options.clipboard;
    this.storagePath = options.storagePath;
    this.pollIntervalMs = Math.max(200, options.pollIntervalMs ?? defaultPollIntervalMs);
    this.maxItems = Math.max(1, options.maxItems ?? CLIPBOARD_HISTORY_MAX_ITEMS);
    this.now = options.now ?? (() => Date.now());
    this.waylandFallbackEnabled = options.enableWaylandFallback ?? isWaylandSession();
    this.onSnapshotChanged = options.onSnapshotChanged;

    this.loadFromDisk();
    this.lastObservedText = this.safeReadClipboard();
  }

  start(): void {
    if (this.pollTimer) return;
    this.lastObservedText = this.safeReadClipboard();
    this.pollTimer = setInterval(() => {
      this.pollOnce();
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  stop(): void {
    if (!this.pollTimer) return;
    clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  getSnapshot(): ClipboardHistorySnapshot {
    const isMac = process.platform === "darwin";
    const waylandWarning = this.waylandFallbackEnabled && this.wlPasteChecked && !this.wlPasteAvailable
      ? "Sesión Wayland detectada: algunos escritorios bloquean leer Ctrl+C en segundo plano. Si no se guardan copias nuevas, instala wl-clipboard (sudo apt install wl-clipboard) o usa X11."
      : undefined;
    const platformNote = isMac
      ? "En macOS, si alguna app restringe leer el portapapeles en segundo plano, revisa Ajustes del Sistema → Privacidad y seguridad → Accesibilidad para Chibi Desk."
      : undefined;
    return {
      items: this.items,
      paused: this.paused,
      maxItems: this.maxItems,
      copyShortcut: isMac ? "⌘C" : "Ctrl+C",
      ...(platformNote ? { platformNote } : {}),
      ...(waylandWarning ? { waylandWarning } : {}),
    };
  }

  pollOnce(): boolean {
    if (this.paused) return false;
    const current = this.safeReadClipboard();
    if (current && current !== this.lastObservedText) {
      return this.acceptObservedText(current);
    }
    if (this.waylandFallbackEnabled && !this.wlPasteInFlight) {
      void this.pollWaylandFallback();
    }
    return false;
  }

  private acceptObservedText(current: string): boolean {
    if (current === this.lastObservedText) return false;
    this.lastObservedText = current;
    const normalized = normalizeClipboardEntryText(current);
    if (!normalized) return false;
    const next = recordClipboardText(this.items, normalized, {
      now: this.now(),
      maxItems: this.maxItems,
      createId: () => randomUUID(),
    });
    if (next === this.items) return false;
    this.items = next;
    this.persistAndEmit();
    return true;
  }

  private async pollWaylandFallback(): Promise<void> {
    if (this.paused || this.wlPasteInFlight) return;
    if (this.wlPasteChecked && !this.wlPasteAvailable) return;
    this.wlPasteInFlight = true;
    try {
      const { stdout } = await execFileAsync("wl-paste", ["--no-newline"], {
        timeout: 1_200,
        maxBuffer: 256 * 1024,
      });
      this.wlPasteChecked = true;
      this.wlPasteAvailable = true;
      if (!this.paused && typeof stdout === "string" && stdout.length > 0) {
        this.acceptObservedText(stdout);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        const wasChecked = this.wlPasteChecked;
        this.wlPasteChecked = true;
        this.wlPasteAvailable = false;
        if (!wasChecked) {
          this.onSnapshotChanged?.(this.getSnapshot());
        }
      }
    } finally {
      this.wlPasteInFlight = false;
    }
  }

  copyItem(id: string): ClipboardHistorySnapshot {
    const entry = this.items.find((item) => item.id === id);
    if (!entry) return this.getSnapshot();
    try {
      this.clipboard.writeText(entry.text);
      this.lastObservedText = entry.text;
    } catch (error) {
      warn("ui", "clipboard history writeText failed", { error: String(error) });
    }
    if (!this.paused) {
      this.items = recordClipboardText(this.items, entry.text, {
        now: this.now(),
        maxItems: this.maxItems,
        createId: () => entry.id,
      });
      this.persistAndEmit();
    }
    return this.getSnapshot();
  }

  deleteItem(id: string): ClipboardHistorySnapshot {
    const next = this.items.filter((item) => item.id !== id);
    if (next.length !== this.items.length) {
      this.items = next;
      this.persistAndEmit();
    }
    return this.getSnapshot();
  }

  setPaused(paused: boolean): ClipboardHistorySnapshot {
    if (this.paused === paused) return this.getSnapshot();
    this.paused = paused;
    if (!paused) {
      // Snapshot current clipboard on resume so anything copied while paused is not captured retroactively.
      this.lastObservedText = this.safeReadClipboard();
    }
    this.persistAndEmit();
    return this.getSnapshot();
  }

  clearHistory(): ClipboardHistorySnapshot {
    if (this.items.length === 0) return this.getSnapshot();
    this.items = [];
    this.lastObservedText = this.safeReadClipboard();
    this.persistAndEmit();
    return this.getSnapshot();
  }

  private safeReadClipboard(): string {
    try {
      const value = this.clipboard.readText();
      return typeof value === "string" ? value : "";
    } catch {
      return "";
    }
  }

  private loadFromDisk(): void {
    if (!this.storagePath) return;
    try {
      const raw = readFileSync(this.storagePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedClipboardHistory>;
      this.paused = parsed.paused === true;
      this.items = sanitizeLoadedEntries(parsed.items, this.maxItems);
    } catch {
      // First run or missing/corrupt file: start with clean empty history.
      this.items = [];
      this.paused = false;
    }
  }

  private persistAndEmit(): void {
    if (this.storagePath) {
      try {
        mkdirSync(dirname(this.storagePath), { recursive: true });
        const payload: PersistedClipboardHistory = {
          version: 1,
          paused: this.paused,
          items: this.items,
        };
        const tempPath = `${this.storagePath}.tmp`;
        writeFileSync(tempPath, JSON.stringify(payload, null, 2), "utf8");
        renameSync(tempPath, this.storagePath);
      } catch (error) {
        debug("ui", "clipboard history persist skipped", { error: String(error) });
      }
    }
    this.onSnapshotChanged?.(this.getSnapshot());
  }
}

let activeClipboardHistoryService: ClipboardHistoryService | null = null;

export function initializeClipboardHistoryService(options: {
  readonly userDataPath: string;
  readonly clipboard: ClipboardAdapter;
  readonly onSnapshotChanged?: (snapshot: ClipboardHistorySnapshot) => void;
}): ClipboardHistoryService {
  if (activeClipboardHistoryService) return activeClipboardHistoryService;
  const service = new ClipboardHistoryService({
    clipboard: options.clipboard,
    storagePath: join(options.userDataPath, "clipboard-history.json"),
    onSnapshotChanged: options.onSnapshotChanged,
  });
  service.start();
  activeClipboardHistoryService = service;
  return service;
}

export function getClipboardHistoryService(): ClipboardHistoryService | null {
  return activeClipboardHistoryService;
}

export function stopClipboardHistoryService(): void {
  activeClipboardHistoryService?.stop();
  activeClipboardHistoryService = null;
}
