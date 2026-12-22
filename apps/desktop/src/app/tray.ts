import { Menu, Tray, type MenuItemConstructorOptions } from "electron";

import { getAppStateSnapshot } from "../state/state-store.js";
import { CHIBI_MODES, CHIBI_MODES_LIST } from "../modes/chibi-modes-contract.js";
import { requestChibiModeChange } from "../modes/chibi-mode-gate.js";
import { getCompanionSnapshot } from "../state/companions-state.js";
import { createTrayIcon } from "./assets.js";
import { hideDefaultPet, isDefaultPetVisible, setDefaultPetPaused, showDefaultPet } from "../pets/companion-carriers.js";
import { t } from "../i18n/index.js";
import { quitOpenPets } from "./lifecycle.js";
import { info, openLogsFolder, warn } from "../shared/logger.js";
import { shellState, togglePaused } from "./state.js";
import { downloadAvailableAppUpdate, getUpdateStatus, openUpdateReleasePage, restartToInstallAppUpdate } from "../updates/update-checker.js";
import { getPluginVoiceOperation, subscribePluginVoiceOperation } from "../plugins/plugin-voice.js";
import { createVoiceAssistantTalkMenuLabel, createVoiceMenuItems } from "./tray-voice-menu.js";
import {
  focusOpenTaskWindows,
  getControlCenterWindow,
  openControlCenterWindow,
} from "../control-center/control-center-window.js";
import { getVoiceAssistantSnapshot, onVoiceAssistantEvent, toggleVoiceAssistant } from "../voice/voice-assistant-host.js";
import { openExternalUrl } from "../platform/external-url-opener.js";
import { isOpenPetsLegacyFeaturesEnabled } from "../shared/openpets-legacy-features.js";
import { loadMenuIcons, type MenuIconName } from "./menu-icons.js";

let tray: Tray | null = null;
let trayMenuGeneration = 0;
let voiceOperationSubscriptionInstalled = false;
let voiceAssistantSubscriptionInstalled = false;

export function createAppTray(): Tray {
  if (tray) {
    return tray;
  }

  tray = new Tray(createTrayIcon());
  tray.setToolTip("Chibi Desk");
  if (process.platform === "win32" || process.platform === "linux") {
    tray.on("click", () => {
      if (getControlCenterWindow()) {
        focusOpenTaskWindows();
      } else {
        openControlCenterWindow("dashboard");
      }
    });
  }
  if (!voiceOperationSubscriptionInstalled) {
    voiceOperationSubscriptionInstalled = true;
    subscribePluginVoiceOperation(() => refreshTrayMenu());
  }
  if (!voiceAssistantSubscriptionInstalled) {
    voiceAssistantSubscriptionInstalled = true;
    onVoiceAssistantEvent(() => refreshTrayMenu());
  }
  refreshTrayMenu();
  info("tray", "created");
  console.log("OpenPets tray created.");

  return tray;
}

const trayIconNames = [
  "apps",
  "controlCenter",
  "download",
  "externalLink",
  "folder",
  "hide",
  "microphone",
  "pause",
  "play",
  "plugin",
  "power",
  "settings",
  "show",
  "terminal",
] as const;

export function refreshTrayMenu(): void {
  if (!tray) {
    return;
  }

  const generation = ++trayMenuGeneration;
  void loadMenuIcons(trayIconNames)
    .then((icons) => {
      if (!tray || generation !== trayMenuGeneration) {
        return;
      }
      applyTrayMenu(icons);
    })
    .catch(() => {
      if (!tray || generation !== trayMenuGeneration) {
        return;
      }
      applyTrayMenu(undefined);
    });
}

function applyTrayMenu(
  icons: Partial<Record<MenuIconName, Electron.NativeImage | undefined>> | undefined,
): void {
  if (!tray) {
    return;
  }

  const iconFor = (name: MenuIconName): { readonly icon?: Electron.NativeImage } => (
    icons?.[name] ? { icon: icons[name] } : {}
  );
  const state = getAppStateSnapshot();
  const companions = getCompanionSnapshot();
  const primary = companions.companions.find((companion) => companion.id === companions.primaryCompanionId);
  const primaryName = primary?.displayName ?? t("common.builtInPet");
  const voiceStatus = getVoiceAssistantSnapshot().status;
  // Talk is opt-in like the pet's Talk button; an active session can always be ended.
  const talkItems: MenuItemConstructorOptions[] = state.preferences.showTalkButton || voiceStatus !== "ended"
    ? [{
        label: createVoiceAssistantTalkMenuLabel(voiceStatus),
        ...iconFor("microphone"),
        click: () => {
          void toggleVoiceAssistant().catch((error: unknown) => warn("tray", "Talk toggle failed", { reason: error instanceof Error ? error.message : String(error) }));
        },
      }]
    : [];

  const petVisible = isDefaultPetVisible();
  const activeMode = state.preferences.activeMode;
  const activeModeLabel = CHIBI_MODES[activeMode].label;
  const modeSubmenuItem: MenuItemConstructorOptions = {
    label: `Modo: ${activeModeLabel}`,
    ...iconFor("controlCenter"),
    submenu: CHIBI_MODES_LIST.map((mode) => ({
      label: mode.label,
      type: "checkbox",
      checked: mode.id === activeMode,
      click: () => {
        void requestChibiModeChange(mode.id, { source: "tray-menu" }).catch((error: unknown) => {
          warn("tray", "mode switch failed", { reason: error instanceof Error ? error.message : String(error) });
        });
      },
    })),
  };
  const menu = Menu.buildFromTemplate([
    {
      label: "Chibi Desk · Chibi Games",
      enabled: false,
    },
    ...createUpdateMenuItems(icons?.download),
    { type: "separator" },
    modeSubmenuItem,
    { type: "separator" },
    ...talkItems,
    ...createVoiceMenuItems(getPluginVoiceOperation()),
    {
      label: t("tray.primaryPet", { name: primaryName }),
      ...iconFor("controlCenter"),
      click: () => openControlCenterWindow("pets"),
    },
    {
      label: petVisible ? t("tray.hidePet", { name: primaryName }) : t("tray.showPet", { name: primaryName }),
      ...iconFor(petVisible ? "hide" : "show"),
      click: () => {
        if (isDefaultPetVisible()) {
          hideDefaultPet();
        } else {
          showDefaultPet();
        }

        refreshTrayMenu();
      },
    },
    {
      label: shellState.paused ? t("tray.resumeAllPets") : t("tray.pauseAllPets"),
      ...iconFor(shellState.paused ? "play" : "pause"),
      click: () => {
        const paused = togglePaused();
        setDefaultPetPaused(paused);
        info("tray", "pause toggled", { paused });
        console.log(paused ? "OpenPets paused." : "OpenPets resumed.");
        refreshTrayMenu();
      },
    },
    { type: "separator" },
    {
      label: t("tray.controlCenter"),
      ...iconFor("apps"),
      click: () => openControlCenterWindow(),
    },
    ...(isOpenPetsLegacyFeaturesEnabled()
      ? [{
          label: t("tray.integrations"),
          ...iconFor("terminal"),
          click: () => openControlCenterWindow("integrations"),
        }]
      : []),
    {
      label: t("cc.nav.guardian"),
      ...iconFor("controlCenter"),
      click: () => openControlCenterWindow("guardian"),
    },
    {
      label: t("tray.plugins"),
      ...iconFor("plugin"),
      click: () => openControlCenterWindow("plugins"),
    },
    {
      label: t("tray.settings"),
      ...iconFor("settings"),
      click: () => openControlCenterWindow("settings"),
    },
    { type: "separator" },
    {
      label: t("tray.website"),
      ...iconFor("externalLink"),
      click: () => {
        void openExternalUrl("https://github.com/jeanpool0612/openChibi").catch((error: unknown) => {
          warn("tray", "website open failed", { reason: error instanceof Error ? error.message : String(error) });
        });
      },
    },
    {
      label: t("tray.openLogsFolder"),
      ...iconFor("folder"),
      click: () => { void openLogsFolder(); },
    },
    { type: "separator" },
    {
      label: t("tray.quit"),
      ...iconFor("power"),
      click: () => quitOpenPets(),
    },
  ]);

  tray.setContextMenu(menu);
}

function createUpdateMenuItems(icon: Electron.NativeImage | undefined): MenuItemConstructorOptions[] {
  const status = getUpdateStatus();
  const version = status.latestVersion ?? t("common.latest");
  if (status.state === "downloaded") {
    return [
      {
        label: t("tray.restartToUpdate", { version }),
        ...(icon ? { icon } : {}),
        click: () => {
          void restartToInstallAppUpdate().catch((error: unknown) => {
            warn("tray", "restart to install update failed", {
              reason: error instanceof Error ? error.message : String(error),
            });
          });
        },
      },
    ];
  }
  if (status.state === "downloading") {
    return [
      {
        label: t("tray.downloadingUpdate", {
          version,
          percent: String(status.downloadPercent ?? 0),
        }),
        ...(icon ? { icon } : {}),
        enabled: false,
      },
    ];
  }
  if (status.state !== "available" || !status.latestVersion) {
    return [];
  }
  const offeredVersion = status.latestVersion;
  return [
    {
      label: t("tray.updateAvailable", { version }),
      ...(icon ? { icon } : {}),
      click: () => {
        const action = status.capability === "in-place"
          ? downloadAvailableAppUpdate(offeredVersion)
          : openUpdateReleasePage(offeredVersion);
        void action.catch((error: unknown) => {
          warn("tray", "update action failed", { reason: error instanceof Error ? error.message : String(error) });
        });
      },
    },
  ];
}
