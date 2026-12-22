import React, { Suspense, lazy } from "react";
import type { ControlCenterApi } from "../../../ipc/control-center-ipc-contract.js";
import type {
  AnnouncementAction,
  AnnouncementActionSlot,
  ResolvedAnnouncement,
} from "../../../updates/announcements-contract.js";
import type { RemotePairingResult } from "../integrations/connections-types.js";
import type { useMotionUnlocks } from "../pets/useMotionUnlocks.js";
import type { usePetsCatalogStore } from "../pets/usePetsCatalogStore.js";
import type { useControlCenterRouter } from "./useControlCenterRouter.js";
import type { usePromoDialogs } from "./usePromoDialogs.js";

const PanelPage = lazy(() => import("../panel/PanelPage.js").then((m) => ({ default: m.PanelPage })));
const PetDetailPage = lazy(() => import("../pets/PetDetailPage.js").then((m) => ({ default: m.PetDetailPage })));
const CompanionsPage = lazy(() => import("../pets/CompanionsPage.js").then((m) => ({ default: m.CompanionsPage })));
const GetPetsPage = lazy(() => import("../pets/GetPetsPage.js").then((m) => ({ default: m.GetPetsPage })));
const AssistantPage = lazy(() => import("../assistant/AssistantPage.js").then((m) => ({ default: m.AssistantPage })));
const GuardianPage = lazy(() => import("../guardian/GuardianPage.js").then((m) => ({ default: m.GuardianPage })));
const ClipboardPage = lazy(() => import("../clipboard/ClipboardPage.js").then((m) => ({ default: m.ClipboardPage })));
const SettingsPage = lazy(() => import("../settings/SettingsPage.js").then((m) => ({ default: m.SettingsPage })));
const PluginsPage = lazy(() => import("../plugins/PluginsPage.js").then((m) => ({ default: m.PluginsPage })));
const AiSetupPage = lazy(() => import("../ai-setup/AiSetupPage.js").then((m) => ({ default: m.AiSetupPage })));
const FeedbackPage = lazy(() => import("../feedback/FeedbackPage.js").then((m) => ({ default: m.FeedbackPage })));
const FeedPage = lazy(() => import("../feed/FeedPage.js").then((m) => ({ default: m.FeedPage })));
const AgentsPage = lazy(() => import("../integrations/index.js").then((m) => ({ default: m.AgentsPage })));
const TeamsView = lazy(() => import("../teams/TeamsView.js").then((m) => ({ default: m.TeamsView })));

/**
 * Route-level lazy page dispatcher for the Control Center shell.
 */
export function ControlCenterRoutes(options: {
  readonly api: ControlCenterApi;
  readonly t: (key: string, vars?: Record<string, string | number>) => string;
  readonly router: ReturnType<typeof useControlCenterRouter>;
  readonly promo: ReturnType<typeof usePromoDialogs>;
  readonly unlocks: ReturnType<typeof useMotionUnlocks>;
  readonly pets: ReturnType<typeof usePetsCatalogStore>;
  readonly openDeepLinkedPet: (route: "pets" | "get-pets", petId: string) => void;
  readonly onAnnouncementAction: (
    announcement: ResolvedAnnouncement,
    action: AnnouncementAction,
    slot: AnnouncementActionSlot,
  ) => Promise<void>;
  readonly onTokenHandoff: (result: RemotePairingResult, endpoint: string | null) => void;
  readonly onOpenLocalAiSetup: () => void;
  readonly legacyFeaturesEnabled?: boolean;
}) {
  const {
    api,
    t,
    router,
    promo,
    unlocks,
    pets,
    openDeepLinkedPet,
    onAnnouncementAction,
    onTokenHandoff,
    onOpenLocalAiSetup,
    legacyFeaturesEnabled = false,
  } = options;

  function renderPetsPage(): React.ReactNode {
    if (pets.selected) {
      const selected = pets.selected;
      return (
        <PetDetailPage
          key={selected.id}
          pet={selected}
          companion={pets.selectedCompanion}
          isPrimary={selected.id === pets.defaultId}
          busy={!!pets.busy}
          api={pets.petDetailApi}
          wardrobeApi={pets.wardrobeApiFor(selected)}
          backLabel={router.currentRoute === "get-pets" ? t("cc.nav.getPets") : t("cc.nav.companions")}
          onBack={router.closePetDetail}
          onInstall={() => void pets.act(t("pets.busy.installing"), () => api.installPet(selected.id))}
          onRemove={() => void pets.act(t("pets.busy.removing"), async () => {
            await api.removePet(selected.id);
            router.closePetDetail();
          })}
          onMakePrimary={() => void pets.handleMakePrimary(selected)}
          onToggleVisible={() => void pets.handleDesktopVisibility(selected)}
          onRename={(displayName) => void pets.handleRename(selected, displayName)}
          onRoaming={(enabled) => void pets.handleRoaming(selected, enabled)}
          onOpenAssistantProviders={router.openAssistantProviders}
          onOpenCreator={legacyFeaturesEnabled
            ? (creatorId) => void api.openCreatorPage(creatorId).catch((err) => pets.setError(String((err as Error)?.message ?? err)))
            : undefined}
          onToggleFavorite={(favorited) => void pets.handleToggleFavorite(selected.id, favorited)}
          installProgress={pets.installProgress}
          claimingTargetKey={unlocks.claimingTargetKey}
          unlockHandlers={unlocks.motionUnlockHandlers}
        />
      );
    }

    if (router.currentRoute === "pets") {
      return (
        <CompanionsPage
          pets={pets.myPets}
          primaryCompanionId={pets.companions?.primaryCompanionId ?? null}
          busy={!!pets.busy}
          onOpen={(petId) => {
            router.pendingDeepLinkPetIdRef.current = null;
            router.setSelectedId(petId);
          }}
          onToggleVisible={(petId) => {
            const entry = pets.allPets.find((pet) => pet.id === petId);
            if (entry) void pets.handleDesktopVisibility(entry);
          }}
          onToggleFavorite={(petId, favorited) => void pets.handleToggleFavorite(petId, favorited)}
          onRemove={(petId) => void pets.act(t("pets.busy.removing"), () => api.removePet(petId))}
          onGetPets={() => router.navigateToRoute("get-pets")}
          onOpenStudio={legacyFeaturesEnabled ? pets.openStudio : undefined}
          onImportFile={() => void pets.act(t("pets.busy.importing"), () => api.installLocalPet())}
        />
      );
    }

    return (
      <GetPetsPage
        motionPets={pets.galleryPets.motion}
        classicPets={pets.galleryPets.classic}
        loading={!pets.state || !pets.catalog}
        counts={{
          total: pets.catalog?.total ?? null,
          motion: pets.galleryPets.totalMotionCount,
          favorites: pets.galleryPets.favoritesCount,
          featured: pets.catalog?.featuredCount ?? null,
          originals: pets.catalog?.originalsCount ?? null,
        }}
        formatTab={pets.formatTab}
        filter={pets.filter}
        sort={pets.sort}
        insightsAvailable={Boolean(pets.catalogInsights?.available)}
        query={pets.query}
        page={pets.catalogPage}
        pageCount={pets.catalog?.pageCount ?? 0}
        busy={!!pets.busy}
        installProgress={pets.installProgress}
        onFormatTabChange={pets.setFormatTab}
        onFilterChange={pets.setFilter}
        onSortChange={pets.setSort}
        onQueryChange={pets.setQuery}
        onPageChange={(page) => void pets.loadCatalogPage(page)}
        onOpen={(petId) => router.setSelectedId(petId)}
        onInstall={(petId) => void pets.act(t("pets.busy.installing"), () => api.installPet(petId))}
        onClaim={unlocks.handleClaimMotionUnlock}
        claimingTargetKey={unlocks.claimingTargetKey}
        onToggleFavorite={(petId, favorited) => void pets.handleToggleFavorite(petId, favorited)}
        onOpenMyPets={() => router.navigateToRoute("pets")}
        onOpenStudio={legacyFeaturesEnabled ? pets.openStudio : undefined}
        onImportFile={() => void pets.act(t("pets.busy.importing"), () => api.installLocalPet())}
        onOpenWebsiteGallery={legacyFeaturesEnabled
          ? () => void api.openGallery().catch((err) => pets.setError(String((err as Error)?.message ?? err)))
          : undefined}
        onRequestPet={() => {
          router.setFeedbackDeepLink({ category: "pet", compose: true });
          router.navigateToRoute("feedback");
        }}
      />
    );
  }

  function renderPage(): React.ReactNode {
    if (router.currentRoute === "dashboard") {
      return (
        <PanelPage
          api={api}
          onNavigate={router.navigateToRoute}
          onOpenAssistantProviders={router.openAssistantProviders}
          onOpenAssistantHistory={router.openAssistantHistory}
          onOpenLocalAiSetup={onOpenLocalAiSetup}
        />
      );
    }
    if (router.petsRouteActive) return renderPetsPage();
    if (router.currentRoute === "assistant") {
      return (
        <AssistantPage
          api={api}
          initialTab={router.assistantTab ?? "chat"}
          onOpenVoiceSettings={router.openSettingsVoice}
        />
      );
    }
    if (router.currentRoute === "guardian") {
      return <GuardianPage api={api} />;
    }
    if (router.currentRoute === "clipboard") {
      return <ClipboardPage api={api} />;
    }
    if (router.currentRoute === "settings") {
      return (
        <SettingsPage
          updateStatus={promo.updateStatus}
          initialTab={router.settingsTab}
          initialAdvancedSubTab={router.advancedSubTab}
          onOpenLocalAiSetup={onOpenLocalAiSetup}
          onTokenHandoff={onTokenHandoff}
        />
      );
    }
    if (router.currentRoute === "plugins") {
      return (
        <PluginsPage
          api={api}
          deepLink={router.pluginsDeepLink}
          onDeepLinkHandled={() => router.setPluginsDeepLink(null)}
          legacyFeaturesEnabled={legacyFeaturesEnabled}
          onRequestPlugin={() => {
            router.setFeedbackDeepLink({ category: "plugin", compose: true });
            router.navigateToRoute("feedback");
          }}
        />
      );
    }
    if (router.currentRoute === "ai-setup") return <AiSetupPage api={api} />;
    if (router.currentRoute === "feedback") {
      return (
        <FeedbackPage
          deepLink={router.feedbackDeepLink}
          onConsumeDeepLink={() => router.setFeedbackDeepLink(null)}
          legacyFeaturesEnabled={legacyFeaturesEnabled}
        />
      );
    }
    if (router.currentRoute === "feed") {
      if (!legacyFeaturesEnabled) {
        return (
          <PanelPage
            api={api}
            onNavigate={router.navigateToRoute}
            onOpenAssistantProviders={router.openAssistantProviders}
            onOpenAssistantHistory={router.openAssistantHistory}
            onOpenLocalAiSetup={onOpenLocalAiSetup}
          />
        );
      }
      return (
        <FeedPage
          deepLink={router.feedDeepLink}
          onConsumeDeepLink={() => router.setFeedDeepLink(null)}
          announcementSnapshot={promo.announcementSnapshot}
          updateStatus={promo.updateStatus}
          motionPets={pets.feedMotionPets}
          installedPetIds={pets.installedPetIdSet}
          installedPluginIds={pets.installedPluginIds}
          composerPetOptions={pets.composerPets}
          installProgress={pets.installProgress}
          petInstallBusy={!!pets.busy}
          onRefreshAnnouncements={promo.handleRefreshAnnouncements}
          onMarkAnnouncementsSeen={promo.handleMarkAnnouncementsFeedSeen}
          onAnnouncementAction={onAnnouncementAction}
          onOpenUpdate={promo.handleOpenUpdateModal}
          onInstallCatalogPet={(petId) => void pets.act(t("pets.busy.installing"), () => api.installPet(petId))}
          onClaimCatalogPet={unlocks.handleClaimMotionUnlock}
          claimingTargetKey={unlocks.claimingTargetKey}
          onOpenPet={(petId) => openDeepLinkedPet(pets.installedPetIdSet.has(petId) ? "pets" : "get-pets", petId)}
          onBrowseAllPets={() => router.navigateToRoute("get-pets")}
          onInstallPlugin={async (pluginId) => {
            const result = await api.installCatalogPlugin(pluginId);
            if (result.ok) {
              const nextIds = new Set(result.snapshot.plugins.map((plugin) => plugin.id));
              pets.setInstalledPluginIds(nextIds);
              return { ok: true as const, installed: nextIds.has(pluginId) };
            }
            return { ok: false as const, error: result.error };
          }}
          onRefreshPetsState={async () => {
            await pets.loadPetsData();
          }}
        />
      );
    }
    if (router.currentRoute === "integrations") {
      return <AgentsPage api={api} onTokenHandoff={onTokenHandoff} />;
    }
    if (!legacyFeaturesEnabled) {
      return (
        <PanelPage
          api={api}
          onNavigate={router.navigateToRoute}
          onOpenAssistantProviders={router.openAssistantProviders}
          onOpenAssistantHistory={router.openAssistantHistory}
          onOpenLocalAiSetup={onOpenLocalAiSetup}
        />
      );
    }
    return <TeamsView api={api} onNavigate={router.navigateToRoute} />;
  }

  return (
    <Suspense fallback={<div className="cc-page-loading" aria-busy="true" />}>
      {renderPage()}
    </Suspense>
  );
}
