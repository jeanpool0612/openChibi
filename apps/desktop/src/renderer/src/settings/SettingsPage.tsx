import React, { Suspense, lazy, useEffect, useState } from "react";
import { IconAdjustmentsHorizontal, IconDeviceDesktop, IconMicrophone, IconTerminal2 } from "@tabler/icons-react";

import { useI18n } from "../i18n";
import type { RemotePairingResult } from "../integrations/connections-types.js";
import { PageHeader, PageNotice, PageTabs, Segmented } from "../shell/page-kit.js";
import { VoiceDevicesSection } from "./general/index.js";
import { VoiceInputSettingsSection } from "./general/VoiceInputSettingsSection.js";
import { SettingsGeneralSection } from "./SettingsGeneralSection.js";
import { SettingsPetBehaviorSection } from "./SettingsPetBehaviorSection.js";
import type { UpdateStatus } from "./settings-types.js";
import { useSettingsStore } from "./use-settings-store.js";
import "./settings-page.css";

const AgentsPage = lazy(() => import("../integrations/index.js").then((m) => ({ default: m.AgentsPage })));
const AiSetupPage = lazy(() => import("../ai-setup/AiSetupPage.js").then((m) => ({ default: m.AiSetupPage })));

type SettingsTab = "general" | "desktop" | "voice" | "advanced";
type AdvancedSubTab = "agents" | "ai-setup";

/**
 * Settings: app-wide preferences in four tabs. General covers startup,
 * language, appearance and updates; Pets on desktop covers what applies to
 * every pet (size, motion, physics, bubbles, the pet pool); Voice devices
 * picks the microphone and speaker; Advanced houses developer tools
 * (Agents & AI Setup) kept out of the main sidebar.
 */
export function SettingsPage({
  updateStatus,
  initialTab,
  initialAdvancedSubTab,
  onOpenLocalAiSetup,
  onTokenHandoff,
}: {
  readonly updateStatus: UpdateStatus | null;
  readonly initialTab?: SettingsTab;
  readonly initialAdvancedSubTab?: AdvancedSubTab;
  readonly onOpenLocalAiSetup?: () => void;
  readonly onTokenHandoff?: (result: RemotePairingResult, endpoint: string | null) => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "general");
  const [advancedSubTab, setAdvancedSubTab] = useState<AdvancedSubTab>(initialAdvancedSubTab ?? "agents");

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);
  useEffect(() => {
    if (initialAdvancedSubTab) setAdvancedSubTab(initialAdvancedSubTab);
  }, [initialAdvancedSubTab]);
  const store = useSettingsStore(t);
  const locked = !store.settings || !!store.busy;

  return (
    <div className="cc-page cc-settings-page">
      <PageHeader title={t("cc.settings.title")} description={t("cc.settings.description")} art="settings" />
      <PageTabs
        label={t("cc.settings.tabs.label")}
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "general", label: t("cc.settings.tabs.general"), icon: <IconAdjustmentsHorizontal /> },
          { id: "desktop", label: t("cc.settings.tabs.desktop"), icon: <IconDeviceDesktop /> },
          { id: "voice", label: t("cc.settings.tabs.voice"), icon: <IconMicrophone /> },
          { id: "advanced", label: "Avanzado", icon: <IconTerminal2 /> },
        ]}
      />
      {store.error && <PageNotice tone="error" onDismiss={store.clearError}>{store.error}</PageNotice>}
      {store.message && <PageNotice tone="success">{store.message}</PageNotice>}
      <div className="cc-stack">
        {tab === "general" && (
          <SettingsGeneralSection
            api={store.api}
            settings={store.settings}
            launchAtLogin={store.launchAtLogin}
            portableStatus={store.portableStatus}
            updateStatus={updateStatus}
            unifiedUpdates={store.unifiedUpdates}
            busy={store.busy}
            locked={locked}
            run={store.run}
            onSetLaunchAtLogin={store.setLaunchAtLogin}
            onChangeLocale={store.changeLocale}
            patchPreferences={store.patchPreferences}
            onOpenLocalAiSetup={onOpenLocalAiSetup}
            onOpenVoiceSettings={() => setTab("voice")}
          />
        )}
        {tab === "desktop" && store.settings && (
          <SettingsPetBehaviorSection
            api={store.api}
            settings={store.settings}
            moverActive={store.moverActive}
            shortcutError={store.shortcutError}
            busy={store.busy}
            locked={locked}
            run={store.run}
            patchPreferences={store.patchPreferences}
            onSaveShortcut={store.savePetToggleShortcut}
            onResetPosition={() => void store.run(t("settings.busy.resetting"), async () => {
              store.applySettingsSnapshot(await store.api.resetDefaultPetPosition());
              store.showMessage(t("settings.toast.positionReset"));
            })}
            onUpdatePetPoolOrder={store.updatePetPoolOrder}
          />
        )}
        {tab === "voice" && (
          <>
            <VoiceDevicesSection
              snapshot={store.voiceDevices}
              busy={store.busy}
              isRefreshing={store.refreshingVoiceDevices}
              onSelectInputDevice={(deviceId) => store.saveVoiceDevice({ preferredInputDeviceId: deviceId }, "settings.voiceDevices.toast.inputSaved")}
              onSelectOutputDevice={(deviceId) => store.saveVoiceDevice({ preferredOutputDeviceId: deviceId }, "settings.voiceDevices.toast.outputSaved")}
              onRefresh={() => void store.refreshVoiceDevices()}
            />
            <VoiceInputSettingsSection
              api={store.api}
              settings={store.settings}
              voiceDevices={store.voiceDevices}
              busy={store.busy}
              onPatchPreferences={store.patchPreferences}
              onSaveVoiceShortcut={store.saveVoiceAssistantShortcut}
            />
          </>
        )}
        {tab === "advanced" && (
          <div className="cc-stack">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
              <div>
                <strong style={{ display: "block", fontSize: 14 }}>Para desarrolladores</strong>
                <span className="cc-meta" style={{ fontSize: 12.5 }}>
                  Integraciones con agentes de código (Claude, Codex, MCP, OpenClaw), conexión remota y prompt de configuración IA.
                </span>
              </div>
              <Segmented
                label="Herramientas avanzadas"
                value={advancedSubTab}
                onChange={setAdvancedSubTab}
                options={[
                  { value: "agents", label: "Agentes" },
                  { value: "ai-setup", label: "Configuración IA" },
                ]}
              />
            </div>
            <Suspense fallback={<div className="cc-page-loading" aria-busy="true" />}>
              {advancedSubTab === "agents"
                ? <AgentsPage api={store.api} onTokenHandoff={onTokenHandoff ?? (() => undefined)} />
                : <AiSetupPage api={store.api} />}
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}
