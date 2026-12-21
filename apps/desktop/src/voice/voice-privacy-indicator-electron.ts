import { screen, type BrowserWindow } from "electron";

import { createAppIcon } from "../app/assets.js";
import { debug } from "../shared/logger.js";
import { VoicePrivacyIndicator, type VoicePrivacyIndicatorSurface } from "./voice-privacy-indicator.js";
import { buildHtmlDataUrl, escapeHtml } from "../shared/html-document.js";
import { createHardenedBrowserWindow } from "../shared/window-factory.js";
import { getAppStateSnapshot } from "../state/state-store.js";

const INDICATOR_WIDTH = 240;
const INDICATOR_HEIGHT = 46;

function resolveActivePetLabel(): string {
  try {
    const state = getAppStateSnapshot();
    const active = state.pets.installed.find((pet) => pet.id === state.preferences.defaultPetId);
    const raw = active?.displayName?.trim();
    if (raw && raw.toLowerCase() !== "openpets") return raw;
  } catch (error) {
    debug("voice", "active pet name lookup fallback for privacy indicator", { error: String(error) });
  }
  return "Chibi";
}

function buildIndicatorUrl(petName: string): string {
  return buildHtmlDataUrl({
    csp: "default-src 'none'; style-src 'unsafe-inline'",
    styles: [
      "*{box-sizing:border-box}",
      "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;font:600 13px/1.2 'Segoe UI',system-ui,sans-serif;color:#fff;-webkit-user-select:none;user-select:none}",
      "body{display:flex;align-items:center;justify-content:center}",
      ".badge{display:inline-flex;align-items:center;gap:8px;white-space:nowrap;padding:8px 14px;border-radius:999px;background:rgba(153,27,27,.95);border:1px solid rgba(254,202,202,.28);box-shadow:0 4px 16px rgba(0,0,0,.3)}",
      ".dot{width:9px;height:9px;flex:0 0 9px;border-radius:50%;background:#fecaca;animation:pulse 1.2s ease-in-out infinite}",
      "@keyframes pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.5;transform:scale(.85)}}",
    ].join(""),
    body: `<div class="badge"><span class="dot"></span><span>${escapeHtml(petName)} está escuchando</span></div>`,
  });
}

function positionIndicatorWindow(window: BrowserWindow): void {
  try {
    const workArea = screen.getPrimaryDisplay().workArea;
    const x = workArea.x + Math.round((workArea.width - INDICATOR_WIDTH) / 2);
    const y = workArea.y + 16;
    window.setBounds({ x, y, width: INDICATOR_WIDTH, height: INDICATOR_HEIGHT }, false);
  } catch (error) {
    debug("voice", "voice privacy indicator positioning skipped", { error: String(error) });
  }
}

class ElectronVoicePrivacyIndicatorSurface implements VoicePrivacyIndicatorSurface {
  #window: BrowserWindow | null = null;
  #visible = false;
  #topmostTimer: NodeJS.Timeout | null = null;
  #loadedLabel = "";

  show(): void {
    this.#visible = true;
    const petName = resolveActivePetLabel();
    const topLevel = process.platform === "darwin" ? "floating" : "screen-saver";
    let window = this.#window;
    if (!window || window.isDestroyed()) {
      const created = createHardenedBrowserWindow({
        width: INDICATOR_WIDTH,
        height: INDICATOR_HEIGHT,
        useContentSize: true,
        show: false,
        frame: false,
        transparent: true,
        resizable: false,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        icon: createAppIcon(),
      }, {
        label: "voice-privacy-indicator",
        logScope: "voice",
      });
      positionIndicatorWindow(created);
      created.setAlwaysOnTop(true, topLevel);
      created.setIgnoreMouseEvents(true);
      // Skip Electron's Dock-hiding process transform; windows.ts owns Dock visibility.
      if (process.platform === "darwin") created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      else if (process.platform === "linux") created.setVisibleOnAllWorkspaces(true);
      created.once("closed", () => {
        this.#window = null;
        this.#visible = false;
        this.#loadedLabel = "";
        if (this.#topmostTimer) clearInterval(this.#topmostTimer);
        this.#topmostTimer = null;
      });
      this.#window = created;
      window = created;
      this.#loadedLabel = petName;
      void created.loadURL(buildIndicatorUrl(petName)).then(() => {
        if (this.#visible && this.#window === created && !created.isDestroyed()) {
          positionIndicatorWindow(created);
          created.showInactive();
        }
      }).catch(() => {
        if (this.#window === created && !created.isDestroyed()) created.destroy();
      });
    } else if (this.#loadedLabel !== petName) {
      this.#loadedLabel = petName;
      void window.loadURL(buildIndicatorUrl(petName)).catch((error: unknown) => {
        debug("voice", "voice privacy indicator reload skipped", { error: String(error) });
      });
    }
    if (!this.#topmostTimer) {
      this.#topmostTimer = setInterval(() => {
        if (!this.#visible || !this.#window || this.#window.isDestroyed()) return;
        this.#window.setAlwaysOnTop(true, topLevel);
      }, 2_000);
      this.#topmostTimer.unref?.();
    }
    if (window && !window.isDestroyed()) {
      positionIndicatorWindow(window);
      window.showInactive();
    }
    debug("app", "voice privacy indicator shown");
  }

  hide(): void {
    this.#visible = false;
    if (this.#topmostTimer) clearInterval(this.#topmostTimer);
    this.#topmostTimer = null;
    if (this.#window && !this.#window.isDestroyed()) this.#window.hide();
    debug("app", "voice privacy indicator hidden");
  }

  destroy(): void {
    const window = this.#window;
    this.#window = null;
    this.#visible = false;
    if (this.#topmostTimer) clearInterval(this.#topmostTimer);
    this.#topmostTimer = null;
    if (window && !window.isDestroyed()) window.destroy();
  }
}

export function createElectronVoicePrivacyIndicator(): VoicePrivacyIndicator {
  return new VoicePrivacyIndicator(() => new ElectronVoicePrivacyIndicatorSurface());
}
