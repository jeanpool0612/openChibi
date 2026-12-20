import React, { useEffect, useRef, useState } from "react";
import type { ControlCenterApi } from "../../../ipc/control-center-ipc-contract.js";
import type { UpdateStatus } from "../../../updates/update-contract.js";
import { useI18n } from "../i18n.js";
import { UpdateModal } from "./UpdateModal.js";

export type UpdateNotificationsApi = Pick<
  ControlCenterApi,
  | "getUpdateStatus"
  | "openUpdateReleasePage"
  | "downloadAppUpdate"
  | "restartToInstallUpdate"
  | "openUpdateReleaseNotes"
  | "snoozeUpdate"
  | "skipUpdateVersion"
  | "onUpdateStatusChanged"
>;

const showDelayMs = 450;

export function UpdateHost({
  api,
  whatsNewSettled,
  openRequestCount,
  isOpen,
  hideBanner,
  openDialog,
  closeDialog,
  onStatusChange,
  onSettled,
}: {
  readonly api: UpdateNotificationsApi;
  readonly whatsNewSettled: boolean;
  readonly openRequestCount: number;
  readonly isOpen: boolean;
  readonly hideBanner: boolean;
  readonly openDialog: (automatic: boolean) => boolean;
  readonly closeDialog: () => void;
  readonly onStatusChange: (status: UpdateStatus | null) => void;
  readonly onSettled: () => void;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const busy = useRef(false);
  const settledRef = useRef(false);
  const lastOpenRequest = useRef(openRequestCount);
  const mounted = useRef(false);

  const markSettled = () => {
    if (!settledRef.current) {
      settledRef.current = true;
      onSettled();
    }
  };

  useEffect(() => {
    let cancelled = false;
    let receivedPush = false;
    mounted.current = true;

    function showStatus(next: UpdateStatus): void {
      setStatus(next);
      onStatusChange(next);
      setLoaded(true);
    }

    const unsubscribe = api.onUpdateStatusChanged((next) => {
      if (!cancelled) {
        receivedPush = true;
        showStatus(next);
      }
    });

    void api.getUpdateStatus().then((next) => {
      if (!cancelled && !receivedPush) {
        showStatus(next);
      }
    }).catch((error: unknown) => {
      if (!cancelled) {
        console.error(`[ControlCenterUpdates] status load failed: ${String(error)}`);
        setLoaded(true);
      }
    });

    return () => {
      cancelled = true;
      mounted.current = false;
      unsubscribe();
    };
  }, [api, onStatusChange]);

  useEffect(() => {
    if (openRequestCount !== lastOpenRequest.current) {
      lastOpenRequest.current = openRequestCount;
      if (whatsNewSettled && status?.state === "available") {
        openDialog(false);
      }
    }
  }, [openRequestCount, whatsNewSettled, status?.state, openDialog]);

  useEffect(() => {
    if (!whatsNewSettled || !loaded || settledRef.current || isOpen) {
      return;
    }
    if (status?.refreshing || status?.state === "idle" || status?.state === "checking") {
      return;
    }
    if (status?.state === "available" && status.shouldAutoPrompt && status.latestVersion) {
      const timer = setTimeout(() => {
        if (!openDialog(true)) {
          markSettled();
        }
      }, showDelayMs);
      return () => clearTimeout(timer);
    }
    markSettled();
  }, [
    whatsNewSettled, loaded, status?.refreshing, status?.state,
    status?.shouldAutoPrompt, status?.latestVersion, isOpen, openDialog,
  ]);

  useEffect(() => {
    if (isOpen && status?.state !== "available") {
      closeDialog();
    }
  }, [isOpen, status?.state, closeDialog]);

  const handleClose = () => {
    closeDialog();
    setActionFailed(false);
    markSettled();
  };

  async function runAction(action: () => Promise<void>): Promise<void> {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setIsBusy(true);
    setActionFailed(false);
    try {
      await action();
    } catch (error) {
      console.error(`[ControlCenterUpdates] action failed: ${String(error)}`);
      if (mounted.current) {
        setActionFailed(true);
      }
    } finally {
      busy.current = false;
      if (mounted.current) {
        setIsBusy(false);
      }
    }
  }

  async function handleActionAndClose(action: () => Promise<unknown>): Promise<void> {
    await action();
    if (mounted.current) {
      handleClose();
    }
  }

  if (!status || !status.latestVersion) {
    return null;
  }
  const version = status.latestVersion;
  const actionError = actionFailed ? t("cc.updates.actionFailed") : undefined;

  if (status.state === "downloading") {
    const percent = status.downloadPercent ?? 0;
    return whatsNewSettled && !hideBanner ? (
      <aside aria-label={t("cc.updates.eyebrow")} className="cc-promo-banner-wrap">
        <div className="cc-promo-banner cc-promo-theme-update">
          <div className="cc-promo-banner-content">
            <span className="cc-promo-banner-badge">v{version}</span>
            <span className="cc-promo-banner-title">
              {t("cc.settings.updates.downloading", { version, percent })}
            </span>
          </div>
          <div style={{ minWidth: 140, height: 6, borderRadius: 999, background: "rgba(255,255,255,0.18)", overflow: "hidden" }}>
            <div style={{ width: `${percent}%`, height: "100%", background: "#38bdf8", transition: "width 180ms ease" }} />
          </div>
        </div>
      </aside>
    ) : null;
  }

  if (status.state === "downloaded") {
    return whatsNewSettled && !hideBanner ? (
      <aside aria-label={t("cc.updates.eyebrow")} className="cc-promo-banner-wrap">
        <div className="cc-promo-banner cc-promo-theme-update">
          <div className="cc-promo-banner-content">
            <span className="cc-promo-banner-badge">v{version}</span>
            <span className="cc-promo-banner-title">
              {t("cc.settings.updates.readyToInstall", { version })}
            </span>
            {actionError && <span role="alert">{actionError}</span>}
          </div>
          <div className="cc-promo-banner-actions">
            <button
              type="button"
              className="cc-promo-banner-btn"
              onClick={() => void runAction(() => api.restartToInstallUpdate())}
              disabled={isBusy}
            >
              {t("cc.settings.updates.restart")}
            </button>
          </div>
        </div>
      </aside>
    ) : null;
  }

  if (status.state !== "available") {
    return null;
  }

  const getUpdate = status.capability === "in-place"
    ? () => api.downloadAppUpdate(version)
    : () => api.openUpdateReleasePage(version);

  return (
    <>
      <UpdateModal
        isOpen={isOpen && whatsNewSettled}
        status={status}
        isBusy={isBusy}
        actionError={actionError}
        onClose={handleClose}
        onDownload={() => void runAction(() => handleActionAndClose(getUpdate))}
        onReleaseNotes={() => void runAction(() => api.openUpdateReleaseNotes(version))}
        onSnooze={() => void runAction(() => handleActionAndClose(() => api.snoozeUpdate(version)))}
        onSkip={() => void runAction(() => handleActionAndClose(() => api.skipUpdateVersion(version)))}
      />

      {whatsNewSettled && !hideBanner && status.shouldShowBanner && (
        <aside aria-label={t("cc.updates.eyebrow")} className="cc-promo-banner-wrap">
          <div className="cc-promo-banner cc-promo-theme-update">
            <div className="cc-promo-banner-content">
              <span className="cc-promo-banner-badge">v{version}</span>
              <span className="cc-promo-banner-title">
                {status.title || t("cc.updates.defaultTitle", { version })}
              </span>
              {actionError && <span role="alert">{actionError}</span>}
            </div>
            <div className="cc-promo-banner-actions">
              <button
                type="button"
                className="cc-promo-banner-btn"
                onClick={() => void runAction(() => handleActionAndClose(getUpdate))}
                disabled={isBusy}
              >
                {status.capability === "in-place"
                  ? t("cc.settings.updates.download")
                  : t("cc.settings.updates.get")}
              </button>
              <button
                type="button"
                className="cc-promo-banner-btn"
                onClick={() => openDialog(false)}
                disabled={isBusy}
              >
                {t("cc.updates.viewUpdate")}
              </button>
              <button
                type="button"
                className="cc-promo-banner-dismiss"
                aria-label={t("cc.updates.remindLater")}
                title={t("cc.updates.remindLater")}
                onClick={() => void runAction(() => handleActionAndClose(() => api.snoozeUpdate(version)))}
                disabled={isBusy}
              >
                ×
              </button>
            </div>
          </div>
        </aside>
      )}
    </>
  );
}
