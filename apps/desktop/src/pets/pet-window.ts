import { app, type BrowserWindow } from "electron";
import { join } from "node:path";

import { getPetThrowPhysics } from "../state/preferences-state.js";
import {
  clampToNearestDisplayIfOffscreen,
  clampToVisibleWorkArea,
  defaultPetWindowSize,
  getDefaultPetInitialPosition,
  isCrossDisplayRoamingEnabled,
  type Point,
  type WindowSize,
} from "../platform/display.js";
import { t } from "../i18n/index.js";
import { debug, error as logError, info, warn } from "../shared/logger.js";
import { type PetMotionState } from "@open-pets/pet-format/animation";
import { shouldPetWindowBeFocusable } from "../platform/wayland-backend.js";
import { adoptPetWindowForLayerShell } from "../platform/wayland-layer-backend.js";
import { toCollapsedPosition } from "./default-pet-chat-geometry.js";
import { isExpandedCarrierState } from "./pet-carrier-surface.js";
import type { AgentPetWindowOptions } from "./pet-window-types.js";
import { movePetActivityWindow, registerPetActivityWindow } from "./pet-activities.js";
import { registerPetGazeWindow, setPetGazeMotionState, suspendPetGazeForMovement } from "./pet-window-gaze.js";
import { installPetWindowInteraction, recoverPetMouseInterop } from "./pet-window-interaction.js";
import { registerPetWindowForFullscreenHiding } from "./pet-fullscreen-hiding.js";
import { beginPetWindowX11MapLifecycle } from "../platform/x11-pet-window-state.js";
import { createPetWindowShowCoordinator, type PetWindowShowCoordinator } from "./pet-window-show-coordinator.js";
import { createHardenedBrowserWindow } from "../shared/window-factory.js";
import {
  _resetEffectiveWaylandBackendCache,
  ensurePetWindowRecord,
  getPetWindowContextMenuInstaller,
  getPetWindowRecord,
  getPetWindowSurfacePort,
  isEffectiveWaylandBackend,
  setPetWindowContextMenuInstaller,
  setPetWindowSurfacePort,
  shouldUseLayerShellBackend,
  shouldUseWaylandNativePetDrag,
  trackedPetWindows,
  type PetWindowContextMenuAction,
  type PetWindowContextMenuInstaller,
  type PetWindowSurfacePort,
} from "./pet-window-registry.js";
import { ensurePinnedHudLayoutListener } from "./pet-window-shape-linux.js";
import { installPetBodyState, setCompanionPresentationBlocked } from "./pet-window-body-bridge.js";
import {
  createRendererRecoveryBudget,
  recordPetWindowDiagnostic,
  resolvePetAlwaysOnTopLevel,
  shouldResetAlwaysOnTopBeforeReassert,
  snapshotPetWindowState,
} from "./pet-window-diagnostics.js";
import { loadExplicitPetContent, loadPersistentPetContent } from "./pet-window-loader.js";

export type {
  AgentPetWindowOptions,
  PetContentRender,
  PetPluginBubbles,
  PetShowMediaOptions,
  PetStatusBadgeReaction,
  PetTransientDisplay,
  PetWindowAudioPayload,
  PetWindowInteractionHooks,
  PetWindowSpeechCompletion,
} from "./pet-window-types.js";
export type { PetWindowContextMenuAction, PetWindowContextMenuInstaller, PetWindowSurfacePort };
export {
  _resetEffectiveWaylandBackendCache,
  isEffectiveWaylandBackend,
  setPetWindowContextMenuInstaller,
  setPetWindowSurfacePort,
  shouldUseLayerShellBackend,
  shouldUseWaylandNativePetDrag,
};
export { createPetBodyMarkup, pluginBubblesCacheKey } from "./pet-window-render.js";
export { refreshPetGazePreference } from "./pet-window-gaze.js";
export { clearTransientReaction, getTransientReactionAnimationMs, mergePetTransientDisplay, preparePetTransientDisplay } from "./pet-transient-policy.js";
export { getTransientDisplayDurationMs } from "./pet-transient-duration.js";
export { isPetWindowDragging, recoverPetMouseInterop, subscribePetWindowSpeechCompletion, subscribePetWindowSpeechStart } from "./pet-window-interaction.js";
export { applyLinuxPetWindowShapeWithExpansion } from "./pet-window-shape-linux.js";
export {
  playPetWindowAudio,
  setPetReactionState,
  setPetSpriteOverride,
  setPetWindowScale,
  speakPetWindowTts,
  stopPetWindowAudio,
  stopPetWindowTts,
} from "./pet-window-media.js";
export {
  acquirePetFetchBlocking,
  applyPetBodyReaction,
  cancelCompanionFiniteAction,
  cancelPetFetchBodyStage,
  getCommittedCompanionAppearance,
  getCompanionPresentation,
  getPetFetchBody,
  hasNonSleepCompanionPresentationClaim,
  invalidateCompanionPresentationOwner,
  markOutfitRefresh,
  measurePetFetchBody,
  observePetFetchChanges,
  setCompanionSemanticState,
  startCompanionFiniteAction,
  startPetFetchBodyStage,
  suspendPetBodies,
} from "./pet-window-body-bridge.js";
export {
  createDefaultPetRender,
  loadExplicitPetContent,
  loadPersistentPetContent,
  refreshDefaultPetFocusPolicy,
} from "./pet-window-loader.js";

let petWindowAlwaysOnTopTimer: NodeJS.Timeout | null = null;
let petWindowOverlaySuppressed = false;
let overlaySuppressorWindow: BrowserWindow | null = null;

function isOverlaySuppressionActive(): boolean {
  if (!petWindowOverlaySuppressed) return false;
  if (overlaySuppressorWindow) {
    const stale = overlaySuppressorWindow.isDestroyed()
      || !overlaySuppressorWindow.isVisible()
      || overlaySuppressorWindow.isMinimized()
      || !overlaySuppressorWindow.isFocused();
    if (stale) {
      recordPetWindowDiagnostic("overlay-suppressed-stale-cleared", {
        ownerDestroyed: overlaySuppressorWindow.isDestroyed(),
        trackedCount: trackedPetWindows.size,
      }, "warn");
      petWindowOverlaySuppressed = false;
      overlaySuppressorWindow = null;
      return false;
    }
  }
  return true;
}

export function setPetWindowOverlaySuppressed(
  suppressed: boolean,
  reason = "unspecified",
  ownerWindow?: BrowserWindow | null,
): void {
  const previous = petWindowOverlaySuppressed;
  petWindowOverlaySuppressed = suppressed;
  overlaySuppressorWindow = suppressed ? (ownerWindow ?? overlaySuppressorWindow) : null;
  if (previous !== suppressed) {
    recordPetWindowDiagnostic("overlay-suppressed-changed", {
      suppressed,
      reason,
      ownerWindowId: ownerWindow && !ownerWindow.isDestroyed() ? ownerWindow.id : null,
      trackedCount: trackedPetWindows.size,
    }, "info");
  }
  reassertAllPetWindows(`overlay-suppressed:${reason}`, !suppressed);
}

export function setPetWindowRecoveryHandler(window: BrowserWindow, handler: (reason: string) => void): void {
  ensurePetWindowRecord(window).recoveryHandler = handler;
}

export function recoverAllPetWindowsAfterSystemEvent(
  reason: string,
  options: { readonly reloadContent?: boolean } = {},
): void {
  recordPetWindowDiagnostic("system-recovery", {
    reason,
    reloadContent: Boolean(options.reloadContent),
    trackedCount: trackedPetWindows.size,
  }, options.reloadContent ? "warn" : "trace");
  for (const candidate of [...trackedPetWindows]) {
    if (candidate.isDestroyed()) {
      trackedPetWindows.delete(candidate);
      continue;
    }
    if (!candidate.isVisible()) continue;
    if (candidate.isMinimized()) {
      recordPetWindowDiagnostic("window-unexpectedly-minimized-restoring", {
        reason,
        state: snapshotPetWindowState(candidate),
      }, "warn");
      candidate.restore();
    }
    applyPetAlwaysOnTop(candidate, reason, { moveTop: true });
    if (!candidate.webContents.isDestroyed()) {
      candidate.webContents.invalidate();
    }
    if (options.reloadContent) {
      const record = getPetWindowRecord(candidate);
      if (record?.recoveryHandler) {
        recordPetWindowDiagnostic("window-content-recovery", {
          reason,
          windowId: candidate.id,
        }, "warn");
        record.recoveryHandler(reason);
      }
    }
  }
}

function reassertAllPetWindows(reason = "reassert", moveTop = false): void {
  for (const candidate of [...trackedPetWindows]) {
    if (candidate.isDestroyed()) {
      trackedPetWindows.delete(candidate);
      continue;
    }
    if (!candidate.isVisible()) continue;
    applyPetAlwaysOnTop(candidate, reason, { moveTop });
  }
}

function ensurePetWindowAlwaysOnTopTimer(): void {
  if (petWindowAlwaysOnTopTimer) return;
  const cadence = process.platform === "win32" ? 3_000 : 2_000;
  petWindowAlwaysOnTopTimer = setInterval(() => {
    for (const candidate of [...trackedPetWindows]) {
      if (candidate.isDestroyed()) trackedPetWindows.delete(candidate);
    }
    reassertAllPetWindows("watchdog-timer", false);
    if (trackedPetWindows.size === 0 && petWindowAlwaysOnTopTimer) {
      clearInterval(petWindowAlwaysOnTopTimer);
      petWindowAlwaysOnTopTimer = null;
    }
  }, cadence);
  petWindowAlwaysOnTopTimer.unref?.();
}

export function createEphemeralPetWindow(options: AgentPetWindowOptions, dismissToken?: string): BrowserWindow {
  return createExplicitPetWindow(options, false, dismissToken);
}

export function createPersistentPetWindow(options: AgentPetWindowOptions, dismissToken?: string): BrowserWindow {
  return createExplicitPetWindow(options, true, dismissToken);
}

function createExplicitPetWindow(options: AgentPetWindowOptions, persistent: boolean, dismissToken?: string): BrowserWindow {
  const window = createBasePetWindow(
    `Chibi Desk — ${options.displayName}`,
    options.position,
    {},
    (fallbackPosition, wasVisible) => {
      // layer-shell backend failed asynchronously — rebuild as a normal window
      // at the pet's latest tracked position, not its original spawn point.
      info("pet.window", "layer-shell failed; rebuilding agent pet as a normal window", { petId: options.petId, position: fallbackPosition, wasVisible });
      const replacement = createBasePetWindowWithMode(`Chibi Desk — ${options.displayName}`, fallbackPosition, {}, false);
      installAgentPetWindow(replacement, options, persistent, dismissToken);
      options.onWindowReplaced?.(replacement);
      if (wasVisible) showPetWindowInactive(replacement);
    },
  );
  if (!window.isDestroyed()) installAgentPetWindow(window, options, persistent, dismissToken);
  return window;
}

function installAgentPetWindow(window: BrowserWindow, options: AgentPetWindowOptions, persistent: boolean, dismissToken?: string): void {
  const surfacePort = getPetWindowSurfacePort();
  const record = ensurePetWindowRecord(window);
  if (persistent) {
    surfacePort.bindCarrierSurface(window);
    record.isCompanionBodyWindow = true;
  }
  installPetBodyState(window);
  if (options.nativeActivities !== false) {
    registerPetActivityWindow(window, persistent ? () => {
      const state = surfacePort.getCarrierPanelState(window);
      return isExpandedCarrierState(state) || state === "compact-chat"
        ? "This pet is busy with an interaction."
        : null;
    } : undefined, (blocked) => setCompanionPresentationBlocked(window, "activity", blocked));
  }
  info("pet.window", "agent window create", { windowId: window.id, petId: options.petId, displayName: options.displayName, position: options.position, hasDisplay: Boolean(options.display), badge: options.badge });
  installPetWindowInteraction(window, {
    useWaylandNativeDrag: shouldUseWaylandNativePetDrag(),
    readWindowPosition,
    getThrowPhysics: getPetThrowPhysics,
    onDragChanged: (dragging) => setCompanionPresentationBlocked(window, "drag", dragging),
  }, options);
  installMotionStatePublisher(window);
  getPetWindowContextMenuInstaller()?.(window, {
    label: persistent ? t("pet.menu.hidePet") : t("pet.menu.closePet"),
    click: options.onCloseRequested,
    get focusSessionWindow() { return options.onFocusSessionWindow; },
    petId: options.petId,
    companion: persistent,
  }, shouldUseLayerShellBackend);
  if (persistent) {
    void loadPersistentPetContent(window, options.petId, false, options.display, options.badge, dismissToken);
  } else {
    void loadExplicitPetContent(window, options.petId, options.display, options.badge, dismissToken, options.scale);
  }
}

function createBasePetWindow(
  title: string,
  position: Point,
  focusOptions: { readonly hasInteractiveInput?: boolean } = {},
  onLayerShellFatal?: (position: Point, wasVisible: boolean) => void,
): BrowserWindow {
  return createBasePetWindowWithMode(title, position, focusOptions, shouldUseLayerShellBackend(), onLayerShellFatal);
}

/** Show pet carriers only after Linux shell-exclusion hints are ready. */
export function showPetWindowInactive(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  const record = ensurePetWindowRecord(window);
  const coordinator = getPetWindowShowCoordinator(window);
  if (!shouldSetX11PetWindowState(window)) {
    coordinator.cancel();
    cancelPetWindowX11MapLifecycle(window);
    showPetWindowNow(window);
    return;
  }

  let lifecycle = record.x11MapLifecycle;
  if (!lifecycle) {
    try {
      lifecycle = beginPetWindowX11MapLifecycle(window.getNativeWindowHandle(), process.env.DISPLAY);
      record.x11MapLifecycle = lifecycle;
      void lifecycle.finished.then(() => {
        if (record.x11MapLifecycle === lifecycle) record.x11MapLifecycle = undefined;
      });
    } catch (error) {
      coordinator.cancel();
      logError("pet.window", "Linux X11 map watcher could not start; showing pet", { windowId: window.id, error: error instanceof Error ? error.message : String(error) });
      showPetWindowNow(window);
      return;
    }
  }
  const showReady = lifecycle.ready.catch((error: unknown) => {
    logError("pet.window", "showing pet after X11 shell exclusion failure", { windowId: window.id, error: error instanceof Error ? error.message : String(error) });
  });
  coordinator.schedule(showReady, () => {
    if (window.isDestroyed()) return;
    showPetWindowNow(window);
  });
}

function showPetWindowNow(window: BrowserWindow): void {
  const showWindow = (): void => {
    window.showInactive();
    if (process.platform === "win32" && !window.isDestroyed()) {
      applyPetAlwaysOnTop(window, "show-now", { moveTop: true });
      if (!window.webContents.isDestroyed()) {
        window.webContents.invalidate();
      }
    }
    recordPetWindowDiagnostic("window-show-now", { state: snapshotPetWindowState(window) }, "info");
  };
  const visibility = getPetWindowRecord(window)?.bodyVisibility;
  if (visibility) visibility.show(showWindow);
  else showWindow();
}

/** Invalidates a pending readiness-gated show before hiding a reusable carrier. */
export function hidePetWindow(window: BrowserWindow, reason = "host"): void {
  if (window.isDestroyed()) return;
  recordPetWindowDiagnostic("window-hide-requested", { reason, state: snapshotPetWindowState(window) }, "info");
  getPetWindowShowCoordinator(window).cancel();
  cancelPetWindowX11MapLifecycle(window);
  const visibility = getPetWindowRecord(window)?.bodyVisibility;
  if (visibility) visibility.hide(() => window.hide());
  else window.hide();
}

function cancelPetWindowX11MapLifecycle(window: BrowserWindow): void {
  const record = getPetWindowRecord(window);
  const lifecycle = record?.x11MapLifecycle;
  if (!lifecycle || !record) return;
  record.x11MapLifecycle = undefined;
  lifecycle.cancel();
}

function getPetWindowShowCoordinator(window: BrowserWindow): PetWindowShowCoordinator {
  const record = ensurePetWindowRecord(window);
  if (record.showCoordinator) return record.showCoordinator;
  const coordinator = createPetWindowShowCoordinator();
  record.showCoordinator = coordinator;
  return coordinator;
}

function shouldSetX11PetWindowState(window: BrowserWindow): boolean {
  return process.platform === "linux" && !isEffectiveWaylandBackend() && getPetWindowRecord(window)?.layerShellBackend !== true;
}

function createBasePetWindowWithMode(
  title: string,
  position: Point,
  focusOptions: { readonly hasInteractiveInput?: boolean },
  useLayerShell: boolean,
  onLayerShellFatal?: (position: Point, wasVisible: boolean) => void,
): BrowserWindow {
  const effectiveWaylandBackend = isEffectiveWaylandBackend();
  const focusable = shouldPetWindowBeFocusable(process.platform, effectiveWaylandBackend, focusOptions.hasInteractiveInput === true);
  const window = createHardenedBrowserWindow({
    title,
    width: defaultPetWindowSize.width,
    height: defaultPetWindowSize.height,
    x: position.x,
    y: position.y,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable,
    show: false,
    hasShadow: false,
    backgroundColor: "#00000000",
    // In layer-shell mode this window never appears on screen — it only
    // renders the pet page offscreen so its frames can be streamed to the
    // native layer-shell helper. The visible pet is the helper's overlay
    // surface, not this window. `paintWhenInitiallyHidden` must be a
    // top-level option so the hidden renderer keeps painting (and therefore
    // `beginFrameSubscription` keeps producing frames); `offscreen` and
    // `backgroundThrottling` belong in webPreferences.
    ...(useLayerShell ? { paintWhenInitiallyHidden: true } : {}),
    webPreferences: {
      preload: join(app.getAppPath(), "dist", "preloads", "pet-preload.cjs"),
      zoomFactor: 1,
      ...(useLayerShell ? { offscreen: true, backgroundThrottling: false } : {}),
    },
  }, {
    label: "pet",
    logScope: "pet.window",
    hideMenu: true,
    allowNavigation: isAllowedPetDocumentUrl,
  });
  const record = ensurePetWindowRecord(window);
  record.layerShellBackend = useLayerShell;
  trackedPetWindows.add(window);
  ensurePinnedHudLayoutListener();
  ensurePetWindowAlwaysOnTopTimer();
  registerPetWindowForFullscreenHiding(window, () => {
    recoverPetMouseInterop(window, "fullscreen-app-closed");
  });
  window.once("closed", () => {
    cancelPetWindowX11MapLifecycle(window);
    if (record.recoveryTimer) {
      clearTimeout(record.recoveryTimer);
      record.recoveryTimer = undefined;
    }
    trackedPetWindows.delete(window);
    recordPetWindowDiagnostic("window-closed", { windowId: window.id, title }, "info");
  });
  pinPetWindowZoom(window);

  record.focusPolicy = focusable;
  record.recoveryBudget = createRendererRecoveryBudget();
  recordPetWindowDiagnostic("window-created", {
    title,
    position,
    focusable,
    useLayerShell,
    state: snapshotPetWindowState(window),
  }, "info");
  applyPetAlwaysOnTop(window, "create");
  window.on("show", () => {
    recordPetWindowDiagnostic("window-event-show", { state: snapshotPetWindowState(window) }, "trace");
    reassertAllPetWindows("window-show", true);
  });
  window.on("hide", () => {
    recordPetWindowDiagnostic("window-event-hide", { state: snapshotPetWindowState(window) }, "info");
  });
  window.on("minimize", () => {
    recordPetWindowDiagnostic("window-event-minimize", { state: snapshotPetWindowState(window) }, "warn");
  });
  window.on("restore", () => {
    recordPetWindowDiagnostic("window-event-restore", { state: snapshotPetWindowState(window) }, "info");
    reassertAllPetWindows("window-restore", true);
  });
  window.on("focus", () => {
    // A pet taking focus can pull keyboard focus away from Control Center.
    recordPetWindowDiagnostic("window-event-focus", { state: snapshotPetWindowState(window) }, "trace");
    reassertAllPetWindows("window-focus", false);
  });
  window.on("blur", () => {
    recordPetWindowDiagnostic("window-event-blur", { state: snapshotPetWindowState(window) }, "trace");
    reassertAllPetWindows("window-blur", true);
  });
  window.on("unresponsive", () => {
    recordPetWindowDiagnostic("window-unresponsive", { state: snapshotPetWindowState(window) }, "warn");
  });
  window.on("responsive", () => {
    recordPetWindowDiagnostic("window-responsive", { state: snapshotPetWindowState(window) }, "info");
    reassertAllPetWindows("window-responsive", true);
  });

  // Show the pet window on all macOS Spaces (desktop workspaces).
  // Without this, the window is bound to the Space where it was created
  // and disappears when the user switches to another Space.
  if (process.platform === "darwin") {
    // skipTransformProcessType: without it Electron hides the Dock on every call,
    // which drops OpenPets out of ⌘-Tab while Control Center is open. Dock
    // visibility is owned by windows.ts (syncDockVisibilityForInternalUi).
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  }

  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription) => {
    logError("pet.window", "renderer load failed", { windowId: window.id, errorCode, errorDescription });
    console.error("Failed to load default pet window.", { errorCode, errorDescription });
  });
  window.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    const fields = { windowId: window.id, level, line, sourceId, message };
    if (level >= 3) logError("pet.window", "renderer console", fields);
    else if (level === 2) warn("pet.window", "renderer console", fields);
    else debug("pet.window", "renderer console", fields);
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    recordPetWindowDiagnostic("render-process-gone", {
      windowId: window.id,
      details,
      state: snapshotPetWindowState(window),
    }, "error");
    console.error("Default pet renderer process gone.", details);
    if (details.reason === "clean-exit" || window.isDestroyed()) return;
    const delayMs = record.recoveryBudget?.recordFailure() ?? null;
    if (delayMs === null) {
      recordPetWindowDiagnostic("renderer-recovery-budget-exhausted", {
        windowId: window.id,
        reason: details.reason,
      }, "error");
      return;
    }
    if (record.recoveryTimer) clearTimeout(record.recoveryTimer);
    recordPetWindowDiagnostic("renderer-recovery-scheduled", {
      windowId: window.id,
      delayMs,
      reason: details.reason,
    }, "warn");
    record.recoveryTimer = setTimeout(() => {
      record.recoveryTimer = undefined;
      if (window.isDestroyed()) return;
      recordPetWindowDiagnostic("renderer-recovery-executing", {
        windowId: window.id,
        state: snapshotPetWindowState(window),
      }, "warn");
      if (record.recoveryHandler) {
        record.recoveryHandler(`render-process-gone:${details.reason}`);
      } else if (!window.webContents.isDestroyed()) {
        window.webContents.reload();
      }
      if (window.isVisible()) {
        applyPetAlwaysOnTop(window, "renderer-recovery", { moveTop: true });
        if (!window.webContents.isDestroyed()) {
          window.webContents.invalidate();
        }
      }
    }, delayMs);
    record.recoveryTimer.unref?.();
  });

  if (useLayerShell) {
    try {
      // Adopt the window into a native layer-shell surface. This patches the
      // display-facing methods on the instance so the rest of the pet stack
      // (controllers, motion engine, content loading) keeps working unchanged
      // while the visible carrier is the helper's overlay surface.
      const surface = adoptPetWindowForLayerShell(window, position, (visible) => getPetWindowRecord(window)?.bodyVisibility?.setVisible(visible, "layer-shell"));
      // Asynchronous startup/runtime failure (helper cannot start, keeps
      // dying, never becomes ready) — tear the offscreen window down and let
      // the caller rebuild the pet as a normal visible window.
      surface.onFatal = () => {
        if (window.isDestroyed()) return;
        logError("pet.window", "layer-shell backend fatal; falling back to a normal window", {});
        // Build and publish the replacement first. The old window's `closed`
        // listener can then see that it no longer owns the controller slot and
        // must not clear the replacement's state.
        try {
          onLayerShellFatal?.(readWindowPosition(window), window.isVisible());
        } catch (error) {
          logError("pet.window", "normal-window fallback failed", error instanceof Error ? error : { error });
        } finally {
          try {
            if (!window.isDestroyed()) window.destroy();
          } catch (error) {
            debug("pet.window", "window destroy after failure skipped", { error: String(error) });
          }
        }
      };
    } catch (error) {
      logError("pet.window", "layer-shell adoption failed; falling back to a normal window", error instanceof Error ? error : { error });
      if (!window.isDestroyed()) window.destroy();
      return createBasePetWindowWithMode(title, position, focusOptions, false);
    }
  }

  return window;
}

function applyPetAlwaysOnTop(
  window: BrowserWindow,
  reason = "reassert",
  options: { readonly moveTop?: boolean } = {},
): void {
  if (window.isDestroyed()) return;
  const record = ensurePetWindowRecord(window);

  if (isOverlaySuppressionActive()) {
    if (!record.layerShellBackend && window.isAlwaysOnTop()) {
      recordPetWindowDiagnostic("always-on-top-suppressed", {
        windowId: window.id,
        reason,
      }, "trace");
      window.setAlwaysOnTop(false);
    }
    return;
  }

  // Layer-shell pets (Wayland) rely on the native helper for Z-order; Electron's
  // setAlwaysOnTop is a no-op there. Degrade gracefully and record this instead of
  // silently claiming success, so a helper failure is observable in the logs.
  if (record.layerShellBackend) {
    if (!record.loggedWaylandTopmost) {
      record.loggedWaylandTopmost = true;
      info("pet.window", "always-on-top delegated to Wayland layer-shell helper", { windowId: window.id });
    }
    return;
  }

  try {
    const wasAlwaysOnTop = window.isAlwaysOnTop();
    const level = resolvePetAlwaysOnTopLevel(process.platform);
    if (!wasAlwaysOnTop && window.isVisible() && reason !== "create") {
      recordPetWindowDiagnostic("always-on-top-lost", {
        reason,
        level,
        state: snapshotPetWindowState(window),
      }, "warn");
    }
    if (shouldResetAlwaysOnTopBeforeReassert(process.platform) && wasAlwaysOnTop) {
      window.setAlwaysOnTop(false);
    }
    window.setAlwaysOnTop(true, level);
    if (process.platform === "win32" && window.isVisible() && (options.moveTop || !wasAlwaysOnTop)) {
      window.moveTop();
      if (!wasAlwaysOnTop && !window.webContents.isDestroyed()) {
        window.webContents.invalidate();
      }
    }
    if (process.platform === "linux") {
      window.setVisibleOnAllWorkspaces(true);
    }
  } catch (error) {
    logError("pet.window", "always-on-top could not be honored", { windowId: window.id, platform: process.platform, reason, error: error instanceof Error ? error.message : String(error) });
  }
}

function installMotionStatePublisher(window: BrowserWindow): void {
  registerPetGazeWindow(window);
  let lastX = window.getPosition()[0];
  let anchorX = lastX;
  let lastSent: PetMotionState = "idle";
  let idleTimer: NodeJS.Timeout | null = null;

  const sendMotionState = (state: PetMotionState): void => {
    if (window.isDestroyed() || lastSent === state) return;
    lastSent = state;
    setPetGazeMotionState(window, state);
    window.webContents.send("openpets:pet-motion", state);
  };

  const scheduleIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!window.isDestroyed()) {
        const currentX = window.getPosition()[0];
        lastX = currentX;
        anchorX = currentX;
      }
      sendMotionState("idle");
    }, 240);
  };

  const handleMove = (): void => {
    if (window.isDestroyed()) return;
    movePetActivityWindow(window);
    suspendPetGazeForMovement(window);
    const [x] = window.getPosition();
    const stepX = x - lastX;
    if (stepX !== 0 && (lastX - anchorX) !== 0 && Math.sign(stepX) !== Math.sign(lastX - anchorX)) {
      anchorX = lastX;
    }
    lastX = x;

    // Accumulate sub-3px steps (smooth roaming moves 1-2 px per 16ms tick)
    // so walk-left / walk-right clips always trigger instead of sliding in idle.
    const accumulatedX = x - anchorX;
    if (Math.abs(accumulatedX) >= 3) {
      anchorX = x;
      sendMotionState(accumulatedX > 0 ? "run-right" : "run-left");
    }
    scheduleIdle();
  };

  window.on("move", handleMove);
  window.on("moved", handleMove);
  window.webContents.on("did-finish-load", () => {
    lastSent = "idle";
    setPetGazeMotionState(window, "idle");
    window.webContents.send("openpets:pet-motion", "idle");
  });
  window.on("closed", () => {
    if (idleTimer) clearTimeout(idleTimer);
  });
}

/**
 * Keep the pet window at 1x zoom. Chromium remembers zoom per host and every
 * file:// page shares one host, so a zoom set on another local page leaks in.
 * The pet page is laid out in window pixels (carrier bounds, hit-testing, the
 * session overlay's measured height), so any zoom desyncs it from the window.
 */
function pinPetWindowZoom(window: BrowserWindow): void {
  const reset = () => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    if (window.webContents.getZoomFactor() !== 1) {
      debug("pet.window", "pet window zoom reset", { zoomFactor: window.webContents.getZoomFactor(), windowId: window.id });
      window.webContents.setZoomFactor(1);
    }
  };
  window.webContents.on("did-finish-load", reset);
  window.webContents.on("zoom-changed", reset);
  window.webContents.setVisualZoomLevelLimits(1, 1).catch((error: unknown) => {
    warn("pet.window", "pet window pinch-zoom lock failed", { error: error instanceof Error ? error.message : String(error) });
  });
}

function isAllowedPetDocumentUrl(url: string): boolean {
  return url.startsWith("data:text/html") || url.startsWith("file://");
}

export function getSafeDefaultPetPosition(position: Point | undefined, size: WindowSize = defaultPetWindowSize): Point {
  const pos = position ?? getDefaultPetInitialPosition(size);
  if (isCrossDisplayRoamingEnabled()) return clampToNearestDisplayIfOffscreen(pos, size);
  return clampToVisibleWorkArea(pos, size);
}

export function readWindowPosition(window: BrowserWindow): Point {
  const [x, y] = window.getPosition();
  const bounds = window.getBounds();
  let rawPos: Point = { x, y };
  if (bounds.width > defaultPetWindowSize.width || bounds.height > defaultPetWindowSize.height) {
    rawPos = toCollapsedPosition(rawPos, { width: bounds.width, height: bounds.height }, defaultPetWindowSize);
  }
  if (isCrossDisplayRoamingEnabled()) return clampToNearestDisplayIfOffscreen(rawPos, defaultPetWindowSize);
  return clampToVisibleWorkArea(rawPos, defaultPetWindowSize);
}
