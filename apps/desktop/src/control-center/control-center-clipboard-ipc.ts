import type { ClipboardHistoryService } from "../clipboard/clipboard-history-service.js";
import {
  CLIPBOARD_HISTORY_MAX_ITEMS,
  type ClipboardHistorySnapshot,
} from "../clipboard/clipboard-history-contract.js";
import type { TypedControlCenterRegisterHandle } from "../ipc/control-center-ipc-contract.js";

const emptySnapshot: ClipboardHistorySnapshot = {
  items: [],
  paused: false,
  maxItems: CLIPBOARD_HISTORY_MAX_ITEMS,
};

export function installControlCenterClipboardIpcHandlers(deps: {
  readonly registerHandle: TypedControlCenterRegisterHandle;
  readonly getService: () => ClipboardHistoryService | null;
}): void {
  const { registerHandle, getService } = deps;

  registerHandle("openpets:clipboard-get-snapshot", () => {
    return getService()?.getSnapshot() ?? emptySnapshot;
  });

  registerHandle("openpets:clipboard-copy-item", (_event, id: unknown) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("ID de elemento del portapapeles no válido.");
    return getService()?.copyItem(id) ?? emptySnapshot;
  });

  registerHandle("openpets:clipboard-delete-item", (_event, id: unknown) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("ID de elemento del portapapeles no válido.");
    return getService()?.deleteItem(id) ?? emptySnapshot;
  });

  registerHandle("openpets:clipboard-set-paused", (_event, paused: unknown) => {
    if (typeof paused !== "boolean") throw new Error("Estado de pausa del portapapeles no válido.");
    return getService()?.setPaused(paused) ?? emptySnapshot;
  });

  registerHandle("openpets:clipboard-clear", () => {
    return getService()?.clearHistory() ?? emptySnapshot;
  });
}
