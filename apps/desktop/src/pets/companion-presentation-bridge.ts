import type { BrowserWindow } from "electron";

import { t } from "../i18n/index.js";
import { transientDisplayMs, type OpenPetsReaction } from "../ipc/local-ipc-protocol.js";
import { openExternalUrl } from "../platform/external-url-opener.js";
import { debug, info, warn } from "../shared/logger.js";
import { getAppStateSnapshot } from "../state/state-store.js";
import type { ManagerCheckInOffer } from "../teams/manager-check-in-service.js";
import type { CompanionStateHandle } from "@open-pets/plugin-sdk/companion";
import type { MotionContextReaction } from "@open-pets/pet-format/motion";
import { petBodyContext } from "./pet-body-state.js";
import { createClickGreeter } from "./pet-click-greeting.js";
import {
  IDLE_SLEEP_DISMISS_TOKEN,
  IDLE_SLEEP_OWNER_PLUGIN_ID,
  isRoutineBackgroundBubblePluginId,
  isTimerOrFocusPluginId,
} from "./pet-idle-sleep.js";
import { recordPetWindowDiagnostic } from "./pet-window-diagnostics.js";
import { motionSetWindowResting } from "./pet-motion-engine.js";
import { createPetTransientPresentation, type PetTransientPresentation } from "./pet-transient-presentation.js";
import type { PetCloudIcon } from "./pet-icon-cloud.js";
import {
  applyPetBodyReaction,
  clearTransientReaction,
  getCompanionPresentation,
  getTransientDisplayDurationMs,
  getTransientReactionAnimationMs,
  hasNonSleepCompanionPresentationClaim,
  isPetWindowDragging,
  mergePetTransientDisplay,
  setPetReactionState,
  type PetPluginBubbles,
  type PetShowMediaOptions,
  type PetStatusBadgeReaction,
  type PetTransientDisplay,
} from "./pet-window.js";
import { getPetWindowRecord, getPetWindowSurfacePort } from "./pet-window-registry.js";
import { PetBubbleArbiter, type ActiveBubble, type PetBubbleSink } from "./plugin-bubble-arbiter.js";

export interface AgentPresentationToken {
  readonly dismissToken: string;
  readonly previousBodyContext: MotionContextReaction | "idle";
}

export interface CompanionPresentationBridgeDeps {
  readonly motionHandleId: string;
  readonly isDisposed: () => boolean;
  readonly isPaused: () => boolean;
  readonly isVisible: () => boolean;
  readonly getWindow: () => BrowserWindow | null;
  readonly showForExternalEvent: () => void;
  readonly refreshContent: () => void;
  readonly openManagerCheckIn: () => void;
  readonly openChat?: () => void;
  readonly onWakeRequested?: (reason: string) => void;
}

const managerCheckInBubblePluginId = "openpets.manager-check-ins";
const busyStatusBadgeMs = 120_000;

function getDefaultTransientReactionAnimationMs(transientDisplay: PetTransientDisplay): number | null {
  return getTransientReactionAnimationMs(transientDisplay);
}

function getDefaultTransientDisplayDurationMs(transientDisplay: PetTransientDisplay): number {
  return getTransientDisplayDurationMs(transientDisplay, getAppStateSnapshot().preferences.bubbleDurationScale);
}

export function createCompanionPresentationBridge(deps: CompanionPresentationBridgeDeps) {
  let underlyingBodyContext: MotionContextReaction | "idle" = "idle";
  const clickGreeter = createClickGreeter();
  let idleSleeping = false;
  let idleSleepGeneration = 0;
  let idleSleepStateHandle: CompanionStateHandle | null = null;

  function wakeFromExternalEvent(reason: string): void {
    if (!idleSleeping) return;
    if (deps.onWakeRequested) {
      deps.onWakeRequested(reason);
    } else {
      setIdleSleeping(false);
    }
  }

  function setIdleSleeping(next: boolean): void {
    if (deps.isDisposed() || idleSleeping === next) return;
    idleSleeping = next;
    const generation = ++idleSleepGeneration;
    const window = deps.getWindow();
    recordPetWindowDiagnostic("companion-sleep-state", { companionId: deps.motionHandleId, sleeping: next, generation });
    if (next) {
      if (window && !window.isDestroyed()) {
        motionSetWindowResting(window, true);
        try {
          const presentation = getCompanionPresentation(window, deps.motionHandleId);
          void presentation.holdState({ pluginId: IDLE_SLEEP_OWNER_PLUGIN_ID, generation }, "resting")
            .then((handle) => {
              if (!idleSleeping || idleSleepGeneration !== generation || deps.isDisposed()) {
                void handle.release().catch((error: unknown) => {
                  debug("pet.default", "stale idle sleep handle release failed", { error: error instanceof Error ? error.message : String(error) });
                });
                return;
              }
              idleSleepStateHandle = handle;
              recordPetWindowDiagnostic("companion-sleep-resting-acquired", { companionId: deps.motionHandleId, generation });
            })
            .catch((error: unknown) => {
              debug("pet.default", "idle sleep semantic resting unavailable; using generic sleep fallback", {
                companionId: deps.motionHandleId,
                error: error instanceof Error ? error.message : String(error),
              });
            });
        } catch (error: unknown) {
          debug("pet.default", "idle sleep presentation unavailable; using generic sleep fallback", {
            companionId: deps.motionHandleId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      deps.refreshContent();
      return;
    }

    const handle = idleSleepStateHandle;
    idleSleepStateHandle = null;
    if (handle) {
      void handle.release().catch((error: unknown) => {
        debug("pet.default", "idle sleep handle release failed", { error: error instanceof Error ? error.message : String(error) });
      });
    }
    if (window && !window.isDestroyed()) {
      motionSetWindowResting(window, false);
    }
    deps.refreshContent();
  }

  function isIdleSleeping(): boolean {
    return idleSleeping;
  }

  function isIdleSleepBlocked(): boolean {
    if (deps.isDisposed() || deps.isPaused() || !deps.isVisible()) return true;
    const window = deps.getWindow();
    if (!window || window.isDestroyed() || isPetWindowDragging(window)) return true;
    if (!getPetWindowRecord(window)?.bodyReady) return true;
    if (transientPresentation.getDisplay() !== null || transientPresentation.getBadge() !== null) return true;
    if (pluginTransientBubble !== null && !isRoutineBackgroundBubblePluginId(pluginTransientBubble.pluginId)) return true;
    if (isTimerOrFocusPluginId(pluginPinnedBubble?.pluginId)) return true;
    if (hasNonSleepCompanionPresentationClaim(window, IDLE_SLEEP_OWNER_PLUGIN_ID)) return true;
    if (getPetWindowSurfacePort().getCarrierPanelState(window) !== "collapsed") return true;
    return false;
  }

  // Plugin bubble slots (SDK v3): the arbiter decides what each slot shows; the
  // sink merges its decisions into the default pet render.
  let pluginTransientBubble: ActiveBubble | null = null;
  let pluginPinnedBubble: ActiveBubble | null = null;
  const managerCheckInPresentationCallbacks = new Map<string, () => void>();
  let pendingManagerCheckInPresentation: (() => void) | null = null;

  const transientPresentation: PetTransientPresentation = createPetTransientPresentation({
    mergeDisplay: mergePetTransientDisplay,
    getDisplayDurationMs: getDefaultTransientDisplayDurationMs,
    getReactionAnimationMs: getDefaultTransientReactionAnimationMs,
    clearReaction: clearTransientReaction,
    badgeExpiryMs: { busy: busyStatusBadgeMs, normal: transientDisplayMs },
    callbacks: {
      onRenderNeeded: () => deps.refreshContent(),
      onReactionIdle: () => {
        const window = deps.getWindow();
        if (window && !window.isDestroyed()) setPetReactionState(window, "idle");
      },
    },
  });

  const defaultPetBubbleSink: PetBubbleSink = {
    present(slot, content) {
      if (deps.isDisposed()) return;
      if (slot === "pinned") pluginPinnedBubble = content;
      else pluginTransientBubble = content;
      if (slot === "transient" && content?.pluginId === managerCheckInBubblePluginId) {
        const onPresented = managerCheckInPresentationCallbacks.get(content.token) ?? pendingManagerCheckInPresentation;
        if (onPresented) {
          managerCheckInPresentationCallbacks.delete(content.token);
          if (pendingManagerCheckInPresentation === onPresented) {
            pendingManagerCheckInPresentation = null;
          }
          onPresented();
        }
      }
      debug("pet.default", "plugin bubble slot", { slot, token: content?.token ?? null, pluginId: content?.pluginId });
      const routineBackground = Boolean(content && isRoutineBackgroundBubblePluginId(content.pluginId));
      if (content && !routineBackground && (slot === "transient" || isTimerOrFocusPluginId(content.pluginId))) {
        wakeFromExternalEvent(`plugin-bubble:${content.pluginId}`);
      }
      // Keep sleeping Chibi undisturbed by periodic ambient bubbles (CPU/RAM or virtual-pet nudges).
      if (idleSleeping && slot === "transient" && routineBackground) {
        return;
      }
      if (content) deps.showForExternalEvent();
      deps.refreshContent();
    },
  };

  /** The default pet's bubble arbiter — the Electron bubbles capability targets this. */
  const defaultPetBubbleArbiter = new PetBubbleArbiter(defaultPetBubbleSink);

  function applyDefaultBodyReaction(reaction: OpenPetsReaction): void {
    const context = petBodyContext(reaction);
    if (context) underlyingBodyContext = context;
    const window = deps.getWindow();
    if (!window || window.isDestroyed()) return;
    applyPetBodyReaction(window, reaction);
  }

  function applyUnderlyingBodyContext(): void {
    const window = deps.getWindow();
    if (!window || window.isDestroyed()) return;
    applyPetBodyReaction(window, underlyingBodyContext);
  }

  function getDefaultPetPluginBubbles(): PetPluginBubbles | null {
    const transient = idleSleeping && pluginTransientBubble && isRoutineBackgroundBubblePluginId(pluginTransientBubble.pluginId)
      ? null
      : pluginTransientBubble;
    if (!transient && !pluginPinnedBubble) return null;
    return { transient, pinned: pluginPinnedBubble };
  }

  function setTransientDisplay(display: PetTransientDisplay): void {
    if (deps.isDisposed()) return;
    debug("pet.default", "transient display set", { reaction: display.reaction, hasMessage: Boolean(display.message), hasReactionMessage: Boolean(display.reactionMessage) });
    transientPresentation.setDisplay(display);
  }

  function applyExternalPetReaction(reaction: OpenPetsReaction): { readonly shown: boolean; readonly reason?: string } {
    if (deps.isPaused()) {
      return { shown: false, reason: "paused" };
    }
    wakeFromExternalEvent(`reaction:${reaction}`);

    setTransientDisplay({ reaction });
    deps.showForExternalEvent();
    applyDefaultBodyReaction(reaction);
    return { shown: deps.isVisible() };
  }

  function applyExternalPetSay(message: string, reaction?: OpenPetsReaction): { readonly shown: boolean; readonly reason?: string } {
    if (deps.isPaused()) {
      return { shown: false, reason: "paused" };
    }
    wakeFromExternalEvent("say");

    if (getAppStateSnapshot().preferences.speechBubblesEnabled === false) {
      if (reaction) applyExternalPetReaction(reaction);
      return { shown: false, reason: "disabled" };
    }

    if (!reaction) transientPresentation.clearStatusBadge();
    setTransientDisplay({ message, reaction });
    deps.showForExternalEvent();
    if (reaction) applyDefaultBodyReaction(reaction);
    return { shown: deps.isVisible() };
  }

  function presentManagerCheckInOffer(
    offer: ManagerCheckInOffer,
    onOpenCheckIn: () => void,
    onPresented: () => void,
  ): { readonly shown: boolean; readonly reason?: string } {
    if (deps.isPaused()) {
      return { shown: false, reason: "paused" };
    }

    pendingManagerCheckInPresentation = onPresented;
    let handleId: string | null = null;
    const handle = defaultPetBubbleArbiter.show(
      managerCheckInBubblePluginId,
      {
        text: `${offer.title}\n${offer.introduction}\n${t("teams.checkIn.description")}`,
        priority: "high",
        durationMs: 12_000,
        actions: [
          {
            id: "open-manager-check-in",
            label: t("teams.checkIn.action.checkInNow"),
            style: "primary",
            dismissesBubble: true,
          },
        ],
      },
      {
        onAction: (actionId) => {
          if (actionId === "open-manager-check-in") {
            onOpenCheckIn();
          }
        },
        onSubmit: () => undefined,
        onDismiss: () => {
          if (handleId) {
            managerCheckInPresentationCallbacks.delete(handleId);
          }
          if (pendingManagerCheckInPresentation === onPresented) {
            pendingManagerCheckInPresentation = null;
          }
        },
      },
    );
    handleId = handle.id;

    if (pendingManagerCheckInPresentation === onPresented) {
      pendingManagerCheckInPresentation = null;
      managerCheckInPresentationCallbacks.set(handle.id, onPresented);
    }

    deps.showForExternalEvent();
    const shown = defaultPetBubbleArbiter.snapshot().current?.token === handle.id;
    return { shown, ...(shown ? {} : { reason: "queued" }) };
  }

  /** Open the private check-in surface without routing through Control Center. */
  function openDefaultPetManagerCheckIn(): void {
    deps.openManagerCheckIn();
  }

  function applyExternalPetShowMedia(options: PetShowMediaOptions): { readonly shown: boolean; readonly reason?: string } {
    if (deps.isPaused()) {
      return { shown: false, reason: "paused" };
    }
    wakeFromExternalEvent("show-media");

    if (getAppStateSnapshot().preferences.speechBubblesEnabled === false) {
      if (options.reaction) applyExternalPetReaction(options.reaction);
      return { shown: false, reason: "disabled" };
    }

    if (!options.reaction) transientPresentation.clearStatusBadge();
    setTransientDisplay({
      message: options.message,
      reaction: options.reaction,
      mediaPath: options.mediaPath,
      displayDurationMs: options.durationMs,
      clickUrl: options.clickUrl,
    });
    deps.showForExternalEvent();
    if (options.reaction) applyDefaultBodyReaction(options.reaction);
    return { shown: deps.isVisible() };
  }

  function applyExternalPetStatusReaction(reaction: OpenPetsReaction | null): void {
    if (reaction !== null && reaction !== "idle") wakeFromExternalEvent(`status:${reaction}`);
    applyDefaultBodyReaction(reaction ?? "idle");
    if (reaction === null || reaction === "idle") transientPresentation.clearStatusBadge();
    else if (!deps.isDisposed()) transientPresentation.setStatusBadge(reaction);
    deps.refreshContent();
  }

  function applyExternalPetCloud(
    cloudIcon: PetCloudIcon,
    options?: {
      readonly openChatOnClick?: boolean;
      readonly onClick?: () => void;
      readonly durationMs?: number;
      readonly persistent?: boolean;
    },
  ): { readonly shown: boolean; readonly reason?: string } {
    if (deps.isPaused()) {
      return { shown: false, reason: "paused" };
    }
    if (cloudIcon !== "sleep") wakeFromExternalEvent(`cloud:${cloudIcon}`);
    if (getAppStateSnapshot().preferences.speechBubblesEnabled === false) {
      return { shown: false, reason: "disabled" };
    }
    if (options?.persistent && cloudIcon === "thinking") {
      transientPresentation.setStatusBadge("thinking");
      deps.showForExternalEvent();
      deps.refreshContent();
      return { shown: deps.isVisible() };
    }
    transientPresentation.clearStatusBadge();
    setTransientDisplay({
      cloudIcon,
      openChatOnClick: options?.openChatOnClick,
      ...(options?.onClick ? { onClick: options.onClick } : {}),
      ...(options?.durationMs === undefined ? {} : { displayDurationMs: options.durationMs }),
    });
    deps.showForExternalEvent();
    return { shown: deps.isVisible() };
  }

  function clearExternalPetCloud(): void {
    const token = transientPresentation.getDismissToken();
    transientPresentation.clearStatusBadge();
    if (token) transientPresentation.dismiss(token);
    deps.refreshContent();
  }

  function handleBubbleDismissed(dismissToken: string): void {
    const window = deps.getWindow();
    debug("pet.default", "bubble dismissed callback", { windowId: window?.id, dismissToken, currentGeneration: transientPresentation.getDismissToken() });
    if (dismissToken === IDLE_SLEEP_DISMISS_TOKEN) {
      wakeFromExternalEvent("sleep-cloud-click");
      return;
    }
    if (PetBubbleArbiter.isArbiterToken(dismissToken)) {
      defaultPetBubbleArbiter.handleDismissed(dismissToken);
      return;
    }
    const result = transientPresentation.dismiss(dismissToken);
    if (!result.matched) {
      debug("pet.default", "bubble dismissed stale token", { dismissToken, currentGeneration: transientPresentation.getDismissToken() });
      return;
    }
    const clickUrl = result.display?.clickUrl;
    if (clickUrl) {
      info("pet.default", "media bubble clicked", { windowId: window?.id });
      void openExternalUrl(clickUrl).catch((error: unknown) => {
        debug("pet.default", "media bubble click open failed", { error: error instanceof Error ? error.message : String(error) });
      });
    }
    if (result.display?.openChatOnClick) {
      deps.openChat?.();
    }
    if (result.display?.onClick) {
      result.display.onClick();
    }
    if (window && !window.isDestroyed()) {
      deps.refreshContent();
    }
  }

  function greetOnClick(): void {
    const companionId = deps.motionHandleId;
    void clickGreeter.greet(() => {
      const window = deps.getWindow();
      if (!window || window.isDestroyed() || isPetWindowDragging(window)) return null;
      return getCompanionPresentation(window, companionId);
    }).then((result) => {
      if (result) debug("pet.default", "click greeting settled", { companionId, status: result.status });
    }).catch((error: unknown) => {
      warn("pet.default", "click greeting failed", { companionId, error: error instanceof Error ? error.message : String(error) });
    });
  }

  function getRenderedDisplay(): PetTransientDisplay | null {
    const transient = transientPresentation.getDisplay();
    if (transient) return transient;
    if (idleSleeping && !deps.isPaused() && !transientPresentation.getBadge()) {
      return { cloudIcon: "sleep", dismissToken: IDLE_SLEEP_DISMISS_TOKEN };
    }
    return null;
  }

  function getRenderedBadge(): PetStatusBadgeReaction | null {
    return transientPresentation.getBadge();
  }

  function getCurrentDismissToken(): string | undefined {
    return transientPresentation.getDismissToken();
  }

  function getAgentBodyContext(): MotionContextReaction | "idle" {
    return underlyingBodyContext;
  }

  function getAgentPresentationToken(previousBodyContext: MotionContextReaction | "idle"): AgentPresentationToken | undefined {
    const dismissToken = transientPresentation.getDismissToken();
    return dismissToken ? { dismissToken, previousBodyContext } : undefined;
  }

  function isAgentPresentationCurrent(token: AgentPresentationToken): boolean {
    return token.dismissToken === transientPresentation.getDismissToken();
  }

  function releaseAgentPresentation(token: AgentPresentationToken): void {
    if (!isAgentPresentationCurrent(token)) return;
    if (!transientPresentation.dismiss(token.dismissToken).matched) return;
    underlyingBodyContext = token.previousBodyContext;
    const window = deps.getWindow();
    if (window && !window.isDestroyed()) {
      applyPetBodyReaction(window, underlyingBodyContext);
    }
    deps.refreshContent();
  }

  function dispose(): void {
    idleSleeping = false;
    idleSleepGeneration += 1;
    const sleepHandle = idleSleepStateHandle;
    idleSleepStateHandle = null;
    if (sleepHandle) {
      void sleepHandle.release().catch((error: unknown) => {
        debug("pet.default", "idle sleep handle dispose release failed", { error: error instanceof Error ? error.message : String(error) });
      });
    }
    transientPresentation.reset();
    try {
      defaultPetBubbleArbiter.dispose();
    } catch (error) {
      warn("pet.default", "bubble disposal failed", { error: error instanceof Error ? error.message : String(error) });
    }
    pluginTransientBubble = null;
    pluginPinnedBubble = null;
    managerCheckInPresentationCallbacks.clear();
    pendingManagerCheckInPresentation = null;
  }

  return {
    defaultPetBubbleArbiter,
    applyUnderlyingBodyContext,
    getDefaultPetPluginBubbles,
    applyExternalPetReaction,
    applyExternalPetSay,
    presentManagerCheckInOffer,
    openDefaultPetManagerCheckIn,
    applyExternalPetShowMedia,
    applyExternalPetStatusReaction,
    applyExternalPetCloud,
    clearExternalPetCloud,
    handleBubbleDismissed,
    greetOnClick,
    setIdleSleeping,
    isIdleSleeping,
    isIdleSleepBlocked,
    getRenderedDisplay,
    getRenderedBadge,
    getCurrentDismissToken,
    getAgentBodyContext,
    getAgentPresentationToken,
    isAgentPresentationCurrent,
    releaseAgentPresentation,
    dispose,
  };
}
