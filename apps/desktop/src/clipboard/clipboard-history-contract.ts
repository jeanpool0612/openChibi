// ---------------------------------------------------------------------------
// Clipboard History contract & pure helpers (zero Node or Electron imports)
// ---------------------------------------------------------------------------

export const CLIPBOARD_HISTORY_MAX_ITEMS = 20;
export const CLIPBOARD_ENTRY_MAX_CHARS = 50_000;
export const CLIPBOARD_PREVIEW_MAX_CHARS = 90;

export type ClipboardHistoryEntry = {
  readonly id: string;
  readonly text: string;
  readonly preview: string;
  readonly copiedAt: number;
  readonly length: number;
  readonly lines: number;
};

export type ClipboardHistorySnapshot = {
  readonly items: readonly ClipboardHistoryEntry[];
  readonly paused: boolean;
  readonly maxItems: number;
  readonly copyShortcut?: "Ctrl+C" | "⌘C";
  readonly platformNote?: string;
  readonly waylandWarning?: string;
};

export function formatClipboardPreview(text: string, maxChars = CLIPBOARD_PREVIEW_MAX_CHARS): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxChars) return singleLine;
  return `${singleLine.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function normalizeClipboardEntryText(rawText: string): string | null {
  if (typeof rawText !== "string") return null;
  if (rawText.trim().length === 0) return null;
  return rawText.length > CLIPBOARD_ENTRY_MAX_CHARS
    ? rawText.slice(0, CLIPBOARD_ENTRY_MAX_CHARS)
    : rawText;
}

export function recordClipboardText(
  items: readonly ClipboardHistoryEntry[],
  rawText: string,
  options: {
    readonly now?: number;
    readonly maxItems?: number;
    readonly createId?: () => string;
  } = {},
): readonly ClipboardHistoryEntry[] {
  const text = normalizeClipboardEntryText(rawText);
  if (!text) return items;

  const now = options.now ?? Date.now();
  const maxItems = Math.max(1, options.maxItems ?? CLIPBOARD_HISTORY_MAX_ITEMS);
  const existing = items.find((entry) => entry.text === text);
  const id = existing?.id ?? options.createId?.() ?? `clip-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const lines = text.split(/\r?\n/).length;

  const nextEntry: ClipboardHistoryEntry = {
    id,
    text,
    preview: formatClipboardPreview(text),
    copiedAt: now,
    length: text.length,
    lines,
  };

  const withoutDuplicate = items.filter((entry) => entry.text !== text);
  return [nextEntry, ...withoutDuplicate].slice(0, maxItems);
}
