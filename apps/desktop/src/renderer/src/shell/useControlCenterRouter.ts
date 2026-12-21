import { useCallback, useEffect, useRef, useState } from "react";
import type { ControlCenterApi } from "../../../ipc/control-center-ipc-contract.js";
import {
  normalizeControlCenterRouteTarget,
  type ControlCenterRouteTarget,
} from "../../../control-center/control-center-route.js";
import type { FeedDeepLink } from "../feed/FeedPage.js";
import type { FeedbackDeepLink } from "../feedback/FeedbackPage.js";
import type { PluginsDeepLink } from "../plugins/PluginsPage.js";
import type { ShellRoute } from "./AppShell.js";

/** Routes whose pages read the pets state and catalog. */
export function isPetsRoute(route: ShellRoute): boolean {
  return route === "pets" || route === "get-pets";
}

function initialControlCenterRoute(): ControlCenterRouteTarget {
  try {
    const params = new URLSearchParams(window.location.search);
    const rawFeedCompose = params.get("feedCompose");
    const rawFeedbackCompose = params.get("feedbackCompose");
    return normalizeControlCenterRouteTarget({
      route: params.get("route"),
      assistantTab: params.get("assistantTab"),
      settingsTab: params.get("settingsTab"),
      petId: params.get("petId"),
      feedFilter: params.get("feedFilter"),
      feedCompose: rawFeedCompose === "1" || rawFeedCompose === "true",
      feedbackCategory: params.get("feedbackCategory"),
      feedbackCompose: rawFeedbackCompose === "1" || rawFeedbackCompose === "true",
      feedbackPostId: params.get("feedbackPostId"),
    });
  } catch {
    return { route: "dashboard" };
  }
}

/**
 * Owns active Control Center route, deep-link targets, selected pet ID, and
 * `onRouteChange` subscription with stable navigation callbacks.
 */
export function useControlCenterRouter(options: {
  readonly api: ControlCenterApi;
  readonly legacyFeaturesEnabled?: boolean;
  readonly onRouteResetPetFilters?: () => void;
}) {
  const { api, legacyFeaturesEnabled = false, onRouteResetPetFilters } = options;

  const [initialTarget] = useState<ControlCenterRouteTarget>(() => initialControlCenterRoute());
  const resolveRoute = useCallback((route: ShellRoute | "whats-new"): {
    readonly route: ShellRoute;
    readonly settingsTab?: "general" | "desktop" | "voice" | "advanced";
    readonly advancedSubTab?: "agents" | "ai-setup";
  } => {
    if (!legacyFeaturesEnabled) {
      if (route === "whats-new" || route === "feed" || route === "teams") {
        return { route: "dashboard" };
      }
      if (route === "integrations") {
        return { route: "settings", settingsTab: "advanced", advancedSubTab: "agents" };
      }
      if (route === "ai-setup") {
        return { route: "settings", settingsTab: "advanced", advancedSubTab: "ai-setup" };
      }
    }
    return { route: route === "whats-new" ? "feed" : route };
  }, [legacyFeaturesEnabled]);

  const initialResolved = resolveRoute(initialTarget.route);
  const [currentRoute, setCurrentRoute] = useState<ShellRoute>(() => initialResolved.route);
  const [assistantTab, setAssistantTab] = useState<"providers" | "history" | undefined>(initialTarget.assistantTab);
  const [settingsTab, setSettingsTab] = useState<"general" | "desktop" | "voice" | "advanced" | undefined>(
    initialTarget.settingsTab ?? initialResolved.settingsTab,
  );
  const [advancedSubTab, setAdvancedSubTab] = useState<"agents" | "ai-setup" | undefined>(initialResolved.advancedSubTab);
  const [selectedId, setSelectedId] = useState(initialTarget.route === "pets" ? initialTarget.petId ?? "" : "");
  const [pluginsDeepLink, setPluginsDeepLink] = useState<PluginsDeepLink | null>(null);
  const [feedbackDeepLink, setFeedbackDeepLink] = useState<FeedbackDeepLink | null>(() => (
    initialTarget.route === "feedback"
      ? {
          category: initialTarget.feedbackCategory,
          compose: initialTarget.feedbackCompose,
          postId: initialTarget.feedbackPostId,
        }
      : null
  ));
  const [feedDeepLink, setFeedDeepLink] = useState<FeedDeepLink | null>(() => (
    initialTarget.route === "feed" && (initialTarget.feedFilter || initialTarget.feedCompose)
      ? {
          ...(initialTarget.feedFilter ? { filter: initialTarget.feedFilter } : {}),
          ...(initialTarget.feedCompose ? { compose: initialTarget.feedCompose } : {}),
          seq: 1,
        }
      : null
  ));

  const deepLinkSeqRef = useRef(1);
  const petDeepLinkGenRef = useRef(0);
  const pendingDeepLinkPetIdRef = useRef<string | null>(null);

  const navigateToRoute = useCallback((route: ShellRoute): void => {
    const resolved = resolveRoute(route);
    petDeepLinkGenRef.current += 1;
    pendingDeepLinkPetIdRef.current = null;
    setPluginsDeepLink(null);
    setCurrentRoute(resolved.route);
    setAssistantTab(undefined);
    setSettingsTab(resolved.settingsTab);
    setAdvancedSubTab(resolved.advancedSubTab);
    setSelectedId("");
  }, [resolveRoute]);

  const openSettingsVoice = useCallback((): void => {
    petDeepLinkGenRef.current += 1;
    pendingDeepLinkPetIdRef.current = null;
    setPluginsDeepLink(null);
    setCurrentRoute("settings");
    setAssistantTab(undefined);
    setSettingsTab("voice");
    setSelectedId("");
  }, []);

  const openAssistantProviders = useCallback((): void => {
    petDeepLinkGenRef.current += 1;
    pendingDeepLinkPetIdRef.current = null;
    setPluginsDeepLink(null);
    setCurrentRoute("assistant");
    setAssistantTab("providers");
    setSelectedId("");
  }, []);

  const openAssistantHistory = useCallback((): void => {
    petDeepLinkGenRef.current += 1;
    pendingDeepLinkPetIdRef.current = null;
    setPluginsDeepLink(null);
    setCurrentRoute("assistant");
    setAssistantTab("history");
    setSelectedId("");
  }, []);

  const closePetDetail = useCallback((): void => {
    petDeepLinkGenRef.current += 1;
    pendingDeepLinkPetIdRef.current = null;
    setSelectedId("");
  }, []);

  const openPluginsDeepLink = useCallback((target: { readonly pluginId?: string; readonly tab?: string }): void => {
    petDeepLinkGenRef.current += 1;
    setCurrentRoute("plugins");
    setAssistantTab(undefined);
    setSelectedId("");
    setPluginsDeepLink({
      ...(target.pluginId ? { pluginId: target.pluginId } : {}),
      ...(target.tab === "installed" || target.tab === "browse" ? { tab: target.tab } : {}),
      seq: ++deepLinkSeqRef.current,
    });
  }, []);

  const openFeedUpdatesDeepLink = useCallback((): void => {
    setFeedDeepLink({ filter: "updates", seq: ++deepLinkSeqRef.current });
    navigateToRoute("feed");
  }, [navigateToRoute]);

  const activatePetDeepLinkState = useCallback((route: "pets" | "get-pets", petId: string): number => {
    const generation = ++petDeepLinkGenRef.current;
    pendingDeepLinkPetIdRef.current = petId;
    setPluginsDeepLink(null);
    setCurrentRoute(route);
    setAssistantTab(undefined);
    setSelectedId(petId);
    return generation;
  }, []);

  useEffect(() => {
    return () => {
      petDeepLinkGenRef.current += 1;
      pendingDeepLinkPetIdRef.current = null;
    };
  }, []);

  useEffect(() => api.onRouteChange((target) => {
    const normalized = normalizeControlCenterRouteTarget(target);
    if (normalized.route === "whats-new") {
      return;
    }
    const resolved = resolveRoute(normalized.route);
    setCurrentRoute(resolved.route);
    setAssistantTab(resolved.route === "assistant" ? normalized.assistantTab : undefined);
    setSettingsTab(resolved.route === "settings" ? (normalized.settingsTab ?? resolved.settingsTab) : undefined);
    setAdvancedSubTab(resolved.advancedSubTab);
    if (resolved.route === "feed" && normalized.route === "feed" && (normalized.feedFilter || normalized.feedCompose)) {
      setFeedDeepLink({
        ...(normalized.feedFilter ? { filter: normalized.feedFilter } : {}),
        ...(normalized.feedCompose ? { compose: normalized.feedCompose } : {}),
        seq: ++deepLinkSeqRef.current,
      });
    }
    if (resolved.route === "feedback" && normalized.route === "feedback") {
      setFeedbackDeepLink({
        category: normalized.feedbackCategory,
        compose: normalized.feedbackCompose,
        postId: normalized.feedbackPostId,
      });
    }
    if (resolved.route === "pets" && normalized.route === "pets" && normalized.petId) {
      // A pet link must open even if the current search or filter hides it.
      onRouteResetPetFilters?.();
      setSelectedId(normalized.petId);
    }
  }), [api, onRouteResetPetFilters, resolveRoute]);

  return {
    currentRoute,
    petsRouteActive: isPetsRoute(currentRoute),
    assistantTab,
    settingsTab,
    advancedSubTab,
    selectedId,
    setSelectedId,
    pluginsDeepLink,
    setPluginsDeepLink,
    feedbackDeepLink,
    setFeedbackDeepLink,
    feedDeepLink,
    setFeedDeepLink,
    petDeepLinkGenRef,
    pendingDeepLinkPetIdRef,
    navigateToRoute,
    openAssistantProviders,
    openAssistantHistory,
    openSettingsVoice,
    closePetDetail,
    openPluginsDeepLink,
    openFeedUpdatesDeepLink,
    activatePetDeepLinkState,
  };
}
