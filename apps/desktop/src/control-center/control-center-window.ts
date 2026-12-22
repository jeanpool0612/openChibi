import { join } from "node:path";

import { app, BrowserWindow, screen } from "electron";

import { createAppIcon } from "../app/assets.js";
import type {
  ControlCenterEventChannel,
  ControlCenterEventMap,
} from "../ipc/control-center-ipc-contract.js";
import type { AgentProvisioningActivityItem } from "../integrations/agent-provisioning-service.js";
import type { ClipboardHistorySnapshot } from "../clipboard/clipboard-history-contract.js";
import type { GuardianSnapshot } from "../guardian/guardian-contract.js";
import type { LocalAiSetupProgress } from "../local-ai-setup/local-ai-setup-contract.js";
import type { LocalWhisperProgress } from "../voice/local-whisper-contract.js";
import type { PetInstallProgress } from "../pets/pet-installation.js";
import { subscribeRenderedOutfits } from "../pets/pet-wardrobe-render-state.js";
import { subscribePetWardrobeChanges } from "../pets/pet-wardrobe.js";
import { setPetWindowOverlaySuppressed } from "../pets/pet-window.js";
import { debug, error as logError, info, warn } from "../shared/logger.js";
import { createHardenedBrowserWindow } from "../shared/window-factory.js";
import type { MotionUnlocksChangeEvent } from "../studio/motion-unlocks-service.js";
import type { UpdateStatus } from "../updates/update-contract.js";
import type { UnifiedUpdateSnapshot } from "../updates/update-coordinator-core.js";
import {
  normalizeControlCenterRoute,
  normalizeControlCenterRouteTarget,
  type ControlCenterRoute,
  type ControlCenterRouteTarget,
} from "./control-center-route.js";

export type { ControlCenterRoute } from "./control-center-route.js";

type InternalUiWindowKind = "control-center";

export interface ControlCenterWindowCleanupCallbacks {
  readonly onRenderProcessGone?: (webContentsId: number) => void;
  readonly onClosed?: (webContentsId: number) => void;
}

// The renderer layout reads slightly oversized at native scale; zoom the whole
// control center out a notch so more content fits without restyling every view.
const controlCenterZoomFactor = 0.9;

let controlCenterWindow: BrowserWindow | null = null;
let inspectedPluginId: string | null = null;
let pendingControlCenterRouteTarget: ControlCenterRouteTarget | null = null;
let windowCleanupCallbacks: ControlCenterWindowCleanupCallbacks = {};
const pendingOverviewBroadcasts = new Map<string, ReturnType<typeof setTimeout>>();

export function registerControlCenterWindowCleanup(callbacks: ControlCenterWindowCleanupCallbacks): void {
  windowCleanupCallbacks = callbacks;
}

export function isPluginInspectedInControlCenter(id: string): boolean {
  return inspectedPluginId === id;
}

export function setInspectedPluginId(id: string | null): void {
  inspectedPluginId = id;
}

export function getControlCenterWindow(): BrowserWindow | null {
  return controlCenterWindow && !controlCenterWindow.isDestroyed() ? controlCenterWindow : null;
}

function getInternalUiWindowKindForWebContents(webContentsId: number): InternalUiWindowKind | null {
  if (controlCenterWindow && !controlCenterWindow.isDestroyed() && controlCenterWindow.webContents.id === webContentsId) {
    return "control-center";
  }
  return null;
}

export function assertAllowedControlCenterSender(
  event: { readonly sender: { readonly id: number } },
  allowedKinds: readonly InternalUiWindowKind[] = ["control-center"],
): void {
  const actualKind = getInternalUiWindowKindForWebContents(event.sender.id);
  if (!actualKind || !allowedKinds.includes(actualKind)) {
    throw new Error("OpenPets internal UI request came from an unexpected window.");
  }
}

function hasOpenInternalUiWindows(): boolean {
  return Boolean(controlCenterWindow && !controlCenterWindow.isDestroyed());
}

/**
 * On macOS OpenPets is a menu bar app: it appears in the Dock and ⌘-Tab only
 * while Control Center is open. The activation policy applies immediately,
 * unlike app.dock.hide()/show() (TransformProcessType), which is asynchronous
 * and can leave the app unable to take focus or update the cursor.
 */
function syncDockVisibilityForInternalUi(): void {
  if (process.platform !== "darwin") return;

  if (hasOpenInternalUiWindows()) {
    app.dock?.setIcon(createAppIcon());
    app.setActivationPolicy("regular");
  } else {
    app.setActivationPolicy("accessory");
  }
}

/**
 * Opening Control Center is an explicit request, so it comes in front of
 * other apps. OpenPets runs without a Dock icon, and on macOS focusing a
 * window does not activate such an app; activate it explicitly.
 */
function resolveControlCenterDisplay(): Electron.Display {
  const primary = screen.getPrimaryDisplay();
  if (process.env.CHIBI_TEST_DISPLAY === "secondary") {
    const secondary = screen.getAllDisplays().find((display) => display.id !== primary.id);
    if (secondary) return secondary;
  }
  return primary;
}

function bringControlCenterToFront(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  if (process.env.CHIBI_TEST_NO_FOCUS === "1") {
    window.showInactive();
    return;
  }
  window.show();
  if (process.platform === "darwin") {
    app.focus({ steal: true });
  } else if (process.platform === "win32") {
    // Briefly toggle alwaysOnTop to break Windows focus-stealing lock on second-instance / tray click.
    if (!window.isAlwaysOnTop()) {
      window.setAlwaysOnTop(true);
      window.setAlwaysOnTop(false);
    }
  }
  window.focus();
  window.moveTop();
  info("ui", "control center bring to front", {
    dockVisible: process.platform === "darwin" ? app.dock?.isVisible() ?? null : null,
    focused: window.isFocused(),
  });
  // Activation is asynchronous on macOS; record whether it actually landed.
  setTimeout(() => {
    if (window.isDestroyed()) return;
    const focusedWindow = BrowserWindow.getFocusedWindow();
    info("ui", "control center focus settled", {
      focused: window.isFocused(),
      visible: window.isVisible(),
      focusedWindowId: focusedWindow?.id ?? null,
      controlCenterWindowId: window.id,
    });
  }, 400);
}

function getControlCenterPreloadPath(): string {
  return join(app.getAppPath(), "dist", "preloads", "control-center-preload.cjs");
}

function getSafeControlCenterDevUrl(): string | null {
  if (app.isPackaged) return null;
  const raw = process.env.OPENPETS_RENDERER_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if ((url.protocol === "http:" || url.protocol === "https:") && ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) {
      return url.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function sendControlCenterEvent<C extends ControlCenterEventChannel>(
  channel: C,
  ...args: ControlCenterEventMap[C]
): void {
  if (!controlCenterWindow || controlCenterWindow.isDestroyed()) return;
  controlCenterWindow.webContents.send(channel, ...args);
}

function sendControlCenterRoute(target: ControlCenterRouteTarget): void {
  sendControlCenterEvent("openpets:control-center-route", target);
}

function routeControlCenterWindow(window: BrowserWindow, target: ControlCenterRouteTarget): void {
  pendingControlCenterRouteTarget = target;
  if (window.webContents.isLoading()) return;
  flushPendingControlCenterRoute(window);
}

function flushPendingControlCenterRoute(window: BrowserWindow): void {
  if (window.isDestroyed() || !pendingControlCenterRouteTarget) return;
  const target = pendingControlCenterRouteTarget;
  pendingControlCenterRouteTarget = null;
  sendControlCenterRoute(target);
}

function controlCenterRouteQuery(
  target: ControlCenterRouteTarget,
): { route: string; assistantTab?: string; settingsTab?: string; petId?: string; feedFilter?: string; feedCompose?: string } {
  return {
    route: target.route,
    ...(target.assistantTab ? { assistantTab: target.assistantTab } : {}),
    ...(target.settingsTab ? { settingsTab: target.settingsTab } : {}),
    ...(target.petId ? { petId: target.petId } : {}),
    ...(target.route === "feed" && target.feedFilter ? { feedFilter: target.feedFilter } : {}),
    ...(target.route === "feed" && target.feedCompose ? { feedCompose: "1" } : {}),
  };
}

function withControlCenterRoute(rawUrl: string, target: ControlCenterRouteTarget): string {
  const url = new URL(rawUrl);
  url.searchParams.set("route", target.route);
  if (target.assistantTab) url.searchParams.set("assistantTab", target.assistantTab);
  if (target.settingsTab) url.searchParams.set("settingsTab", target.settingsTab);
  if (target.petId) url.searchParams.set("petId", target.petId);
  if (target.route === "feed" && target.feedFilter) url.searchParams.set("feedFilter", target.feedFilter);
  if (target.route === "feed" && target.feedCompose) url.searchParams.set("feedCompose", "1");
  return url.toString();
}

export function openControlCenterWindow(route: ControlCenterRoute = "dashboard"): void {
  openControlCenterWindowTarget({ route: normalizeControlCenterRoute(route) });
}

export function openControlCenterWindowTarget(target: ControlCenterRouteTarget): void {
  const safeTarget = normalizeControlCenterRouteTarget(target);
  if (controlCenterWindow && !controlCenterWindow.isDestroyed()) {
    setPetWindowOverlaySuppressed(true, "control-center-reopen", controlCenterWindow);
    syncDockVisibilityForInternalUi();
    bringControlCenterToFront(controlCenterWindow);
    routeControlCenterWindow(controlCenterWindow, safeTarget);
    return;
  }

  // Wide enough for the sidebar plus the pet page's two side-by-side panels;
  // clamp to the work area so it never spawns larger than small laptop screens.
  const targetDisplay = resolveControlCenterDisplay();
  const { workArea } = targetDisplay;
  const width = Math.min(1020, Math.floor(workArea.width * 0.85));
  const height = Math.min(720, Math.floor(workArea.height * 0.85));
  const x = Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2));
  const y = Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2));
  const window = createHardenedBrowserWindow({
    title: "Chibi Desk — Centro de Control",
    x,
    y,
    width,
    height,
    minWidth: 780,
    minHeight: 560,
    show: false,
    icon: createAppIcon(),
    backgroundColor: "#f8fbff",
    webPreferences: {
      preload: getControlCenterPreloadPath(),
      zoomFactor: controlCenterZoomFactor,
    },
  }, {
    label: "control-center",
    logScope: "ui",
    hideMenu: true,
  });

  controlCenterWindow = window;
  const unsubscribeWardrobe = subscribePetWardrobeChanges(broadcastWardrobeChanged);
  const unsubscribeRendered = subscribeRenderedOutfits(broadcastWardrobeChanged);
  // Capture webContents.id now, before it can ever be destroyed -- the
  // "closed" handler below fires after window.webContents is already gone,
  // and reading .webContents.id at that point throws "Object has been
  // destroyed" (same bug class as the original Control Center crash fixed
  // in #179, recurring here at a different call site introduced later).
  const webContentsId = window.webContents.id;
  syncDockVisibilityForInternalUi();
  window.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) {
      inspectedPluginId = null;
    }
  });
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription) => {
    console.error("Failed to load Control Center renderer.", { errorCode, errorDescription });
    logError("ui", "control center load failed", { errorCode, errorDescription });
  });
  window.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    const fields = { level, line, sourceId, message };
    if (level >= 3) logError("ui", "control center console", fields);
    else if (level === 2) warn("ui", "control center console", fields);
    else debug("ui", "control center console", fields);
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    inspectedPluginId = null;
    console.error("Control Center renderer process gone.", details);
    logError("ui", "control center renderer gone", details);
    windowCleanupCallbacks.onRenderProcessGone?.(webContentsId);
  });
  window.on("closed", () => {
    unsubscribeWardrobe();
    unsubscribeRendered();
    windowCleanupCallbacks.onClosed?.(webContentsId);
    controlCenterWindow = null;
    inspectedPluginId = null;
    for (const timer of pendingOverviewBroadcasts.values()) {
      clearTimeout(timer);
    }
    pendingOverviewBroadcasts.clear();
    setPetWindowOverlaySuppressed(false, "control-center-closed");
    syncDockVisibilityForInternalUi();
  });
  window.on("focus", () => {
    debug("ui", "control center focused", {});
    setPetWindowOverlaySuppressed(true, "control-center-focus", window);
    window.moveTop();
  });
  window.on("blur", () => {
    debug("ui", "control center blurred", { focusedWindowId: BrowserWindow.getFocusedWindow()?.id ?? null });
    setPetWindowOverlaySuppressed(false, "control-center-blur");
  });
  window.on("minimize", () => {
    debug("ui", "control center minimized", {});
    setPetWindowOverlaySuppressed(false, "control-center-minimize");
  });
  window.on("hide", () => {
    debug("ui", "control center hidden", {});
    setPetWindowOverlaySuppressed(false, "control-center-hide");
  });
  let shownOnInitialLoad = false;
  const showInitialWindow = () => {
    if (shownOnInitialLoad || window.isDestroyed()) return;
    shownOnInitialLoad = true;
    setPetWindowOverlaySuppressed(true, "control-center-initial-show", window);
    bringControlCenterToFront(window);
  };
  const showFallbackTimer = setTimeout(showInitialWindow, 1_200);
  showFallbackTimer.unref?.();
  window.once("closed", () => clearTimeout(showFallbackTimer));
  window.once("ready-to-show", showInitialWindow);
  pendingControlCenterRouteTarget = safeTarget;
  window.webContents.on("did-finish-load", () => {
    // Chromium remembers per-host zoom, which can override the initial
    // webPreferences value after reloads; pin it on every load.
    window.webContents.setZoomFactor(controlCenterZoomFactor);
    flushPendingControlCenterRoute(window);
    showInitialWindow();
  });

  const devUrl = getSafeControlCenterDevUrl();
  const load = devUrl
    ? window.loadURL(withControlCenterRoute(devUrl, safeTarget))
    : window.loadFile(join(app.getAppPath(), "dist", "renderer", "index.html"), { query: controlCenterRouteQuery(safeTarget) });
  load.catch((error: unknown) => {
    console.error("Failed to load Control Center.", error);
  });
}

export function focusOpenTaskWindows(): void {
  syncDockVisibilityForInternalUi();
  if (controlCenterWindow && !controlCenterWindow.isDestroyed()) {
    bringControlCenterToFront(controlCenterWindow);
  }
}

export function broadcastWardrobeChanged(petId: string): void {
  sendControlCenterEvent("openpets:pet-wardrobe-changed", petId);
}

export function broadcastStudioSessionChanged(): void {
  sendControlCenterEvent("openpets:studio-session-changed");
}

export function broadcastStudioAuthError(message: string): void {
  sendControlCenterEvent("openpets:studio-auth-error", message);
}

export function broadcastMotionUnlocksChanged(event: MotionUnlocksChangeEvent): void {
  sendControlCenterEvent("openpets:motion-unlocks-changed", event);
}

/** Tells an open Control Center that Manager Check-in data changed (sync, submission, pause). */
export function broadcastManagerCheckInsRefresh(): void {
  sendControlCenterEvent("openpets:manager-check-ins-refresh");
}

/** Tell the open Control Center to re-fetch the plugin snapshot (e.g. after a locale change). */
export function broadcastPluginRecordsRefresh(): void {
  sendControlCenterEvent("openpets:plugins-refresh");
}

export function broadcastPluginOverviewChanged(pluginId: string): void {
  if (!controlCenterWindow || controlCenterWindow.isDestroyed()) {
    return;
  }
  if (pendingOverviewBroadcasts.has(pluginId)) {
    return;
  }
  const timer = setTimeout(() => {
    pendingOverviewBroadcasts.delete(pluginId);
    sendControlCenterEvent("openpets:plugin-overview-changed", pluginId);
  }, 50);
  timer.unref?.();
  pendingOverviewBroadcasts.set(pluginId, timer);
}

/** Tell the open Control Center that update status changed (e.g. background check, snooze, or skip). */
export function broadcastUpdateStatusChanged(status: UpdateStatus): void {
  sendControlCenterEvent("openpets:update-status-changed", status);
}

/** Tell the open Control Center to re-fetch the dashboard snapshot (e.g. after personality or default pet changes). */
export function broadcastDashboardRefresh(): void {
  sendControlCenterEvent("openpets:dashboard-refresh");
}

export function broadcastSettingsRefresh(): void {
  sendControlCenterEvent("openpets:settings-refresh");
}

export function broadcastCompanionsRefresh(): void {
  sendControlCenterEvent("openpets:companions-refresh");
}

export function broadcastPetsRefresh(): void {
  sendControlCenterEvent("openpets:pets-refresh");
}

export function broadcastProvidersRefresh(): void {
  sendControlCenterEvent("openpets:providers-refresh");
}

export function broadcastAiSetupActivity(items: readonly AgentProvisioningActivityItem[]): void {
  sendControlCenterEvent("openpets:ai-setup-activity", items);
}

/** Push throttled unified update snapshots only while Control Center is open. */
export function broadcastUpdateSnapshot(snapshot: UnifiedUpdateSnapshot): void {
  sendControlCenterEvent("openpets:update-snapshot-changed", snapshot);
}

/** Push catalog pet download/extraction progress to Control Center while open. */
export function broadcastPetInstallProgress(progress: PetInstallProgress | null): void {
  sendControlCenterEvent("openpets:pet-install-progress", progress);
}

/** Push live PC Guardian snapshots to Control Center while open. */
export function broadcastGuardianSnapshot(snapshot: GuardianSnapshot): void {
  sendControlCenterEvent("openpets:guardian-snapshot-changed", snapshot);
}

/** Push live Local AI first-launch wizard progress to Control Center while open. */
export function broadcastLocalAiSetupProgress(progress: LocalAiSetupProgress): void {
  sendControlCenterEvent("openpets:local-ai-setup-progress", progress);
}

/** Push live Local Whisper installation progress to Control Center while open. */
export function broadcastLocalWhisperProgress(progress: LocalWhisperProgress): void {
  sendControlCenterEvent("openpets:local-whisper-progress", progress);
}

/** Push live Clipboard History snapshots to Control Center while open. */
export function broadcastClipboardSnapshot(snapshot: ClipboardHistorySnapshot): void {
  sendControlCenterEvent("openpets:clipboard-snapshot-changed", snapshot);
}
