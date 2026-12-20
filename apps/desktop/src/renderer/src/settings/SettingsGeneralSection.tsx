import React from "react";

import type { ControlCenterApi } from "../../../ipc/control-center-ipc-contract.js";
import { Button } from "../components/ui/Button.js";
import { useI18n } from "../i18n.js";
import { Segmented, Select, SettingRow, SettingsGroup, Switch, type ChoiceOption } from "../shell/page-kit.js";
import { AppLaunchersSection } from "./general/index.js";
import { SettingsAboutSection } from "./SettingsAboutSection.js";
import { SettingsUpdatesSection } from "./SettingsUpdatesSection.js";
import type {
  AppearanceTheme,
  LaunchAtLoginState,
  PortableStatus,
  PreferencePatch,
  SettingsState,
  UnifiedUpdateSnapshot,
  UpdateStatus,
} from "./settings-types.js";

/** General settings tab: launch behavior, language, theme, updates, and local app launchers. */
export function SettingsGeneralSection({
  api,
  settings,
  launchAtLogin,
  portableStatus,
  updateStatus,
  unifiedUpdates,
  busy,
  locked,
  run,
  onSetLaunchAtLogin,
  onChangeLocale,
  patchPreferences,
  onOpenLocalAiSetup,
  onOpenVoiceSettings,
}: {
  readonly api: ControlCenterApi;
  readonly settings: SettingsState | null;
  readonly launchAtLogin: LaunchAtLoginState | null;
  readonly portableStatus?: PortableStatus | null;
  readonly updateStatus: UpdateStatus | null;
  readonly unifiedUpdates: UnifiedUpdateSnapshot | null;
  readonly busy: string;
  readonly locked: boolean;
  readonly run: (label: string, fn: () => Promise<void>) => Promise<void>;
  readonly onSetLaunchAtLogin: (checked: boolean) => void;
  readonly onChangeLocale: (locale: string) => void;
  readonly patchPreferences: (patch: PreferencePatch, successKey: string) => void;
  readonly onOpenLocalAiSetup?: () => void;
  readonly onOpenVoiceSettings?: () => void;
}) {
  const { t, localePreference, availableLocales } = useI18n();
  const preferences = settings?.preferences;

  const languageOptions: ChoiceOption<string>[] = [
    { value: "system", label: t("settings.language.system") },
    ...availableLocales
      .filter((option) => option.value !== "system")
      .map((option) => ({ value: option.value, label: option.label })),
  ];
  const appearanceOptions: ChoiceOption<AppearanceTheme>[] = [
    { value: "system", label: t("settings.appearance.system") },
    { value: "light", label: t("settings.appearance.light") },
    { value: "dark", label: t("settings.appearance.dark") },
  ];
  const launchTitle = t("settings.general.launchAtLogin.title");
  const showTitle = t("settings.general.showOnLaunch.title");

  return (
    <>
      <SettingsGroup title={t("cc.settings.group.app")}>
        {portableStatus?.active ? (
          <SettingRow
            label="Modo portable (USB)"
            description={`Datos guardados junto al ejecutable (${portableStatus.dataDir ?? "data\\"}). El inicio con Windows y el registro de desinstalación están desactivados; las claves de API se cifran por equipo.`}
            control={(
              <Button
                variant="secondary"
                size="compact"
                onClick={() => void api.openPortableDataFolder()}
              >
                Abrir carpeta data
              </Button>
            )}
          />
        ) : (
          <SettingRow
            label={launchTitle}
            description={launchAtLogin?.supported
              ? t("settings.general.launchAtLogin.supported")
              : t("settings.general.launchAtLogin.unsupported")}
            control={(
              <Switch
                label={launchTitle}
                checked={launchAtLogin?.enabled ?? false}
                disabled={!launchAtLogin?.supported || !!busy}
                onChange={onSetLaunchAtLogin}
              />
            )}
          />
        )}
        <SettingRow
          label={showTitle}
          description={t("settings.general.showOnLaunch.description")}
          control={(
            <Switch
              label={showTitle}
              checked={preferences?.openDefaultPetOnLaunch ?? false}
              disabled={locked}
              onChange={(checked) => patchPreferences({ openDefaultPetOnLaunch: checked }, "settings.toast.startupSaved")}
            />
          )}
        />
        <SettingRow
          label={t("settings.language.title")}
          description={t("settings.language.description")}
          control={(
            <Select
              label={t("settings.language.title")}
              options={languageOptions}
              value={localePreference}
              disabled={!!busy}
              onChange={onChangeLocale}
            />
          )}
        />
        <SettingRow
          label={t("settings.appearance.title")}
          description={t("settings.appearance.description")}
          control={(
            <Segmented
              label={t("settings.appearance.title")}
              options={appearanceOptions}
              value={preferences?.appearanceTheme ?? "system"}
              disabled={locked}
              onChange={(theme) => patchPreferences({ appearanceTheme: theme }, "settings.toast.appearanceSaved")}
            />
          )}
        />
        {onOpenLocalAiSetup && (
          <SettingRow
            label="Asistente de IA local"
            description="Detecta Strata, Ollama o LM Studio en tu equipo, recomienda el mejor modelo para tu hardware o conecta un servidor."
            control={(
              <Button variant="secondary" size="compact" onClick={onOpenLocalAiSetup}>
                Abrir asistente
              </Button>
            )}
          />
        )}
        {onOpenVoiceSettings && (
          <SettingRow
            label="Voz local (whisper.cpp)"
            description="Instala o configura el reconocimiento de voz 100 % local sin nube, elige tu micrófono y prueba el nivel."
            control={(
              <Button variant="secondary" size="compact" onClick={onOpenVoiceSettings}>
                Configurar voz local
              </Button>
            )}
          />
        )}
      </SettingsGroup>

      <SettingsUpdatesSection
        api={api}
        preferences={preferences}
        updateStatus={updateStatus}
        unifiedUpdates={unifiedUpdates}
        portableActive={Boolean(portableStatus?.active)}
        busy={busy}
        locked={locked}
        run={run}
        patchPreferences={patchPreferences}
      />

      <AppLaunchersSection api={api} />

      <SettingsAboutSection version={updateStatus?.currentVersion} portableActive={Boolean(portableStatus?.active)} />
    </>
  );
}
