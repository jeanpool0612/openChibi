import React, { useEffect, useMemo, useState } from "react";
import {
  IconArchive,
  IconChevronDown,
  IconChevronRight,
  IconExternalLink,
  IconHistory,
  IconRefresh,
  IconRotateClockwise,
  IconSearch,
  IconSettings,
  IconShieldCheck,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";

import type {
  GuardianDuplicateGroup,
  GuardianExplainRequest,
  GuardianExplainResult,
  GuardianQuarantineItem,
  GuardianSettingsPatch,
  GuardianSnapshot,
} from "../../../guardian/guardian-contract.js";
import type { ControlCenterApi } from "../../../ipc/control-center-ipc-contract.js";
import { PageHeader, PageNotice, PageTabs, type PageTab } from "../shell/page-kit.js";
import { GuardianSettingsTab } from "./GuardianSettingsTab.js";
import "./guardian-page.css";

type GuardianTab = "scan" | "quarantine" | "history" | "settings";
type ScanSectionId = "duplicates" | "unused" | "large" | "startup" | "processes";

const ALL_SECTIONS_CLOSED: Readonly<Record<ScanSectionId, boolean>> = {
  duplicates: false,
  unused: false,
  large: false,
  startup: false,
  processes: false,
};

const ALL_SECTIONS_OPEN: Readonly<Record<ScanSectionId, boolean>> = {
  duplicates: true,
  unused: true,
  large: true,
  startup: true,
  processes: true,
};

type PendingConfirmation =
  | {
      readonly kind: "quarantine";
      readonly title: string;
      readonly reason: string;
      readonly files: readonly string[];
    }
  | {
      readonly kind: "trash-files";
      readonly title: string;
      readonly reason: string;
      readonly files: readonly string[];
    }
  | {
      readonly kind: "permanent-delete";
      readonly item: GuardianQuarantineItem;
    }
  | {
      readonly kind: "disable-startup";
      readonly entryId: string;
      readonly name: string;
      readonly command: string;
    };

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatDate(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString("es-ES", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(timestamp);
  }
}

function daysRemaining(expiresAt: number): number {
  return Math.max(0, Math.ceil((expiresAt - Date.now()) / (24 * 60 * 60 * 1000)));
}

export function GuardianPage({ api }: { readonly api: ControlCenterApi }) {
  const [activeTab, setActiveTab] = useState<GuardianTab>("scan");
  const [snapshot, setSnapshot] = useState<GuardianSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeHasQuarantineLink, setNoticeHasQuarantineLink] = useState(false);
  const [selectedUnused, setSelectedUnused] = useState<ReadonlySet<string>>(new Set());
  const [selectedLarge, setSelectedLarge] = useState<ReadonlySet<string>>(new Set());
  const [dupKeepChoice, setDupKeepChoice] = useState<Readonly<Record<string, string>>>({});
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const [doubleConfirmChecked, setDoubleConfirmChecked] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [explanation, setExplanation] = useState<GuardianExplainResult | null>(null);
  const [openSections, setOpenSections] = useState<Readonly<Record<ScanSectionId, boolean>>>(ALL_SECTIONS_CLOSED);

  function toggleSection(section: ScanSectionId) {
    setOpenSections((prev) => ({ ...prev, [section]: !prev[section] }));
  }

  function focusSection(section: ScanSectionId) {
    setOpenSections((prev) => ({ ...prev, [section]: true }));
    requestAnimationFrame(() => {
      document.getElementById(`guardian-sec-${section}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  const anySectionOpen = Object.values(openSections).some(Boolean);

  useEffect(() => {
    let active = true;
    void api.getGuardianSnapshot()
      .then((snap) => {
        if (active) setSnapshot(snap);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    const unsubscribe = api.onGuardianSnapshotChanged((next) => {
      if (active) setSnapshot(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);

  const activeQuarantineItems = useMemo(
    () => (snapshot?.quarantineItems ?? []).filter((item) => item.status === "quarantined"),
    [snapshot],
  );
  const expiredCount = useMemo(
    () => activeQuarantineItems.filter((item) => item.expiresAt <= Date.now()).length,
    [activeQuarantineItems],
  );

  const tabs: readonly PageTab<GuardianTab>[] = [
    { id: "scan", label: "Escaneo", icon: <IconSearch size={16} /> },
    {
      id: "quarantine",
      label: activeQuarantineItems.length > 0 ? `Cuarentena (${activeQuarantineItems.length})` : "Cuarentena",
      icon: <IconArchive size={16} />,
    },
    { id: "history", label: "Historial", icon: <IconHistory size={16} /> },
    { id: "settings", label: "Ajustes", icon: <IconSettings size={16} /> },
  ];

  async function runAction(action: () => Promise<void>, progressText?: string) {
    setError(null);
    setNoticeHasQuarantineLink(false);
    setBusy(true);
    setBusyMessage(progressText ?? null);
    try {
      await action();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setBusyMessage(null);
    }
  }

  async function handleScan() {
    setExplanation(null);
    setSelectedUnused(new Set());
    setSelectedLarge(new Set());
    setDupKeepChoice({});
    setPendingConfirm(null);
    await runAction(async () => {
      const result = await api.runGuardianScan();
      setSnapshot(result.snapshot);
      setNotice(`Escaneo completado en ${(result.report.durationMs / 1000).toFixed(1)} s (${result.report.totalFilesScanned} archivos revisados).`);
    });
  }

  async function handlePatchSettings(patch: GuardianSettingsPatch) {
    await runAction(async () => {
      const next = await api.updateGuardianSettings(patch);
      setSnapshot(next);
      setNotice("Ajustes del Guardián guardados.");
    });
  }

  async function handleExplain(request: GuardianExplainRequest) {
    setError(null);
    setExplaining(true);
    try {
      const result = await api.explainGuardianFinding(request);
      setExplanation(result);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExplaining(false);
    }
  }

  async function executePendingConfirmation() {
    if (!pendingConfirm || busy) return;
    const current = pendingConfirm;

    if (current.kind === "quarantine") {
      await runAction(async () => {
        const res = await api.quarantineGuardianFiles(current.files, current.reason);
        setSnapshot(res.snapshot);
        setSelectedUnused(new Set());
        setSelectedLarge(new Set());
        setPendingConfirm(null);
        setDoubleConfirmChecked(false);
        if (res.errors.length > 0) {
          setError(
            res.movedCount > 0
              ? `Movidos ${res.movedCount}, pero hubo errores: ${res.errors.join(" | ")}`
              : `No se pudo mover ningún archivo: ${res.errors.join(" | ")}`,
          );
        } else if (res.movedCount === 0) {
          setError("No se movió ningún archivo.");
        } else {
          setNotice(`${res.movedCount} archivo(s) movidos a ${quarantineDestShort} con verificación SHA-256.`);
          setNoticeHasQuarantineLink(true);
        }
      }, `Moviendo ${current.files.length} archivo(s) y verificando SHA-256…`);
      return;
    }

    if (current.kind === "trash-files") {
      await runAction(async () => {
        const res = await api.trashGuardianFiles(current.files, current.reason);
        setSnapshot(res.snapshot);
        setSelectedUnused(new Set());
        setSelectedLarge(new Set());
        setPendingConfirm(null);
        setDoubleConfirmChecked(false);
        if (res.errors.length > 0) {
          setError(
            res.trashedCount > 0
              ? `Enviados ${res.trashedCount} a Papelera, con errores: ${res.errors.join(" | ")}`
              : `No se pudo enviar ningún archivo a la Papelera: ${res.errors.join(" | ")}`,
          );
        } else {
          setNotice(`${res.trashedCount} copia(s) enviada(s) a la Papelera de Windows (espacio liberado en la carpeta original).`);
        }
      }, `Enviando ${current.files.length} archivo(s) a la Papelera de Windows…`);
      return;
    }

    if (current.kind === "permanent-delete") {
      await runAction(async () => {
        const next = await api.deleteGuardianItem(current.item.id, true);
        setSnapshot(next);
        setPendingConfirm(null);
        setDoubleConfirmChecked(false);
        setNotice(`Eliminado definitivamente: ${current.item.fileName}.`);
      }, "Eliminando archivo definitivamente…");
      return;
    }

    if (current.kind === "disable-startup") {
      await runAction(async () => {
        const next = await api.disableGuardianStartup(current.entryId);
        setSnapshot(next);
        setPendingConfirm(null);
        setDoubleConfirmChecked(false);
        setNotice(`Inicio desactivado para "${current.name}". Puedes reactivarlo desde Historial.`);
      }, "Desactivando programa de inicio…");
    }
  }

  function handleCancelModal() {
    if (busy) {
      void api.cancelGuardianQuarantine().catch(() => undefined);
      setBusyMessage("Cancelando operación…");
      return;
    }
    setPendingConfirm(null);
    setDoubleConfirmChecked(false);
  }

  useEffect(() => {
    if (!pendingConfirm) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleCancelModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingConfirm, busy]);

  function keepPathForGroup(group: GuardianDuplicateGroup): string {
    return dupKeepChoice[group.id] ?? group.suggestedKeepPath;
  }

  function toggleSelection(
    current: ReadonlySet<string>,
    setter: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,
    path: string,
  ) {
    const next = new Set(current);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setter(next);
  }

  const settings = snapshot?.settings;
  const report = snapshot?.lastReport ?? null;
  const isTrialMode = settings?.trialMode ?? true;
  const isScanning = snapshot?.scanning ?? false;
  const quarantineDestShort = snapshot?.activeQuarantineKind === "smb" ? "cuarentena SMB (servidor)" : "cuarentena local";

  return (
    <div className="cc-page guardian-page">
      <PageHeader
        title="Guardián del PC"
        description="Analiza archivos duplicados, sin usar, grandes, inicio de Windows y procesos en segundo plano de forma determinista. Strata solo explica y recomienda."
        actions={(
          isScanning ? (
            <button
              type="button"
              className="cc-btn"
              onClick={() => void api.cancelGuardianScan()}
            >
              Cancelar escaneo
            </button>
          ) : (
            <button
              type="button"
              className="cc-btn cc-btn-primary"
              disabled={busy || !snapshot}
              onClick={() => void handleScan()}
            >
              <IconRefresh size={16} /> Escanear ahora
            </button>
          )
        )}
      />

      {isTrialMode && settings && (
        <div className="guardian-trial-banner" role="status">
          <div>
            <strong>Modo prueba activo (solo informar)</strong>
            <p>
              El Guardián muestra el informe completo pero no habilita acciones hasta que compruebes que no marca nada importante.
            </p>
          </div>
          <button
            type="button"
            className="cc-btn cc-btn-primary"
            disabled={busy}
            onClick={() => void handlePatchSettings({ trialMode: false })}
          >
            <IconShieldCheck size={16} /> Todo correcto, activar acciones
          </button>
        </div>
      )}

      {error && <PageNotice tone="error">{error}</PageNotice>}
      {notice && !error && (
        <PageNotice tone="success">
          <div className="guardian-notice-row">
            <span>{notice}</span>
            {noticeHasQuarantineLink && activeTab !== "quarantine" && (
              <button
                type="button"
                className="cc-btn"
                onClick={() => setActiveTab("quarantine")}
              >
                Ver en Cuarentena ({activeQuarantineItems.length})
              </button>
            )}
          </div>
        </PageNotice>
      )}
      {snapshot?.lastAutoNotice && !error && (
        <PageNotice tone="warning">{snapshot.lastAutoNotice}</PageNotice>
      )}

      {pendingConfirm && (
        <div
          className="guardian-modal-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !busy) {
              handleCancelModal();
            }
          }}
        >
          <div className="guardian-confirm-card" role="alertdialog" aria-modal="true" aria-label="Confirmar acción del Guardián">
            {pendingConfirm.kind === "quarantine" && (
              <>
                <strong>{pendingConfirm.title}</strong>
                <p className="guardian-section-sub">
                  Se copiarán con verificación SHA-256 a <strong>{quarantineDestShort}</strong> (<code>{snapshot?.activeQuarantineTarget}</code>) antes de retirarlos de su ubicación. Podrás restaurarlos con 1 clic durante {settings?.quarantineRetentionDays ?? 30} días.
                </p>
                <ul className="guardian-confirm-files">
                  {pendingConfirm.files.map((filePath) => <li key={filePath}>{filePath}</li>)}
                </ul>
                {busyMessage && <p className="guardian-section-sub"><strong>{busyMessage}</strong></p>}
                <div className="guardian-row-actions">
                  <button type="button" className="cc-btn cc-btn-primary" disabled={busy} onClick={() => void executePendingConfirmation()}>
                    {busy ? "Moviendo y verificando…" : `Confirmar mover a cuarentena (${pendingConfirm.files.length})`}
                  </button>
                  <button type="button" className="cc-btn" onClick={handleCancelModal}>
                    {busy ? "Cancelar transferencia" : "Cancelar"}
                  </button>
                </div>
              </>
            )}

            {pendingConfirm.kind === "trash-files" && (
              <>
                <strong>{pendingConfirm.title}</strong>
                <p className="guardian-section-sub">
                  Se enviarán a la <strong>Papelera de Windows</strong> (no es un borrado definitivo; podrás recuperarlos desde la Papelera si los necesitas). La copia marcada como &quot;Se queda en tu PC&quot; no se toca.
                </p>
                <ul className="guardian-confirm-files">
                  {pendingConfirm.files.map((filePath) => <li key={filePath}>{filePath}</li>)}
                </ul>
                {busyMessage && <p className="guardian-section-sub"><strong>{busyMessage}</strong></p>}
                <div className="guardian-row-actions">
                  <button type="button" className="cc-btn cc-btn-primary" disabled={busy} onClick={() => void executePendingConfirmation()}>
                    {busy ? "Enviando a Papelera…" : `Confirmar enviar a Papelera (${pendingConfirm.files.length})`}
                  </button>
                  <button type="button" className="cc-btn" onClick={handleCancelModal}>Cancelar</button>
                </div>
              </>
            )}

            {pendingConfirm.kind === "disable-startup" && (
              <>
                <strong>¿Desactivar programa de inicio &quot;{pendingConfirm.name}&quot;?</strong>
                <p className="guardian-row-path">{pendingConfirm.command}</p>
                <p className="guardian-section-sub">Se guardará copia de seguridad para poder reactivarlo con 1 clic desde Historial.</p>
                {busyMessage && <p className="guardian-section-sub"><strong>{busyMessage}</strong></p>}
                <div className="guardian-row-actions">
                  <button type="button" className="cc-btn cc-btn-primary" disabled={busy} onClick={() => void executePendingConfirmation()}>
                    {busy ? "Desactivando…" : "Confirmar desactivación"}
                  </button>
                  <button type="button" className="cc-btn" onClick={handleCancelModal}>Cancelar</button>
                </div>
              </>
            )}

            {pendingConfirm.kind === "permanent-delete" && (
              <>
                <strong>Confirmación extra: borrado definitivo</strong>
                <p className="guardian-row-path">{pendingConfirm.item.originalPath}</p>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={doubleConfirmChecked}
                    disabled={busy}
                    onChange={(e) => setDoubleConfirmChecked(e.target.checked)}
                  />
                  Entiendo que este archivo se eliminará definitivamente sin pasar por la Papelera y no se podrá restaurar.
                </label>
                {busyMessage && <p className="guardian-section-sub"><strong>{busyMessage}</strong></p>}
                <div className="guardian-row-actions">
                  <button
                    type="button"
                    className="cc-btn cc-btn-primary"
                    disabled={busy || !doubleConfirmChecked}
                    onClick={() => void executePendingConfirmation()}
                  >
                    {busy ? "Eliminando…" : "Confirmar borrado definitivo"}
                  </button>
                  <button type="button" className="cc-btn" onClick={handleCancelModal}>
                    Cancelar
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {explanation && (
        <div className="guardian-explain-box">
          <div className="guardian-section-header">
            <strong><IconSparkles size={15} /> Explicación de Chibi (Strata): {explanation.subject}</strong>
            <button type="button" className="cc-btn" onClick={() => setExplanation(null)}>Cerrar</button>
          </div>
          <p>{explanation.explanation}</p>
        </div>
      )}

      <PageTabs
        label="Secciones del Guardián del PC"
        tabs={tabs}
        value={activeTab}
        onChange={(next) => setActiveTab(next as GuardianTab)}
      />

      {activeTab === "scan" && (
        <div className="cc-stack">
          {!report ? (
            <div className="guardian-section guardian-empty">
              Todavía no has ejecutado ningún escaneo. Pulsa <strong>Escanear ahora</strong> para analizar Descargas, Escritorio, programas de inicio y procesos.
            </div>
          ) : (
            <>
              <div className="guardian-summary-grid">
                <button
                  type="button"
                  className={`guardian-stat-card ${openSections.duplicates ? "is-open" : ""}`}
                  onClick={() => focusSection("duplicates")}
                >
                  <span className="guardian-stat-label">Duplicados</span>
                  <span className="guardian-stat-value">{report.summary.duplicateGroups}</span>
                  <span className="guardian-stat-sub">Recuperable: {formatBytes(report.summary.duplicateRecoverableBytes)}</span>
                </button>
                <button
                  type="button"
                  className={`guardian-stat-card ${openSections.unused ? "is-open" : ""}`}
                  onClick={() => focusSection("unused")}
                >
                  <span className="guardian-stat-label">Sin usar (&gt; {settings?.unusedMonths ?? 6} meses)</span>
                  <span className="guardian-stat-value">{report.summary.unusedCount}</span>
                  <span className="guardian-stat-sub">{formatBytes(report.summary.unusedTotalBytes)}</span>
                </button>
                <button
                  type="button"
                  className={`guardian-stat-card ${openSections.large ? "is-open" : ""}`}
                  onClick={() => focusSection("large")}
                >
                  <span className="guardian-stat-label">Archivos grandes</span>
                  <span className="guardian-stat-value">{report.summary.largeCount}</span>
                  <span className="guardian-stat-sub">{formatBytes(report.summary.largeTotalBytes)}</span>
                </button>
                <button
                  type="button"
                  className={`guardian-stat-card ${openSections.startup ? "is-open" : ""}`}
                  onClick={() => focusSection("startup")}
                >
                  <span className="guardian-stat-label">Inicio Windows</span>
                  <span className="guardian-stat-value">{report.summary.startupCount}</span>
                  <span className="guardian-stat-sub">Entradas activas</span>
                </button>
                <button
                  type="button"
                  className={`guardian-stat-card ${openSections.processes ? "is-open" : ""}`}
                  onClick={() => focusSection("processes")}
                >
                  <span className="guardian-stat-label">Procesos a revisar</span>
                  <span className="guardian-stat-value">{report.summary.suspiciousProcessCount}</span>
                  <span className="guardian-stat-sub">Solo informativo</span>
                </button>
              </div>

              <div className="guardian-toolbar-row">
                <div className="guardian-row-meta">
                  Último escaneo: {formatDate(report.scannedAt)} · {report.totalFilesScanned} archivos analizados · {report.skippedProtectedCount} elementos protegidos/proyectos omitidos. Haz clic en una tarjeta o sección para desplegarla.
                </div>
                <button
                  type="button"
                  className="cc-btn"
                  onClick={() => setOpenSections(anySectionOpen ? ALL_SECTIONS_CLOSED : ALL_SECTIONS_OPEN)}
                >
                  {anySectionOpen ? "Plegar todo" : "Expandir todo"}
                </button>
              </div>

              {/* Duplicados */}
              <section id="guardian-sec-duplicates" className="guardian-section">
                <div className="guardian-section-header">
                  <button
                    type="button"
                    className="guardian-section-toggle"
                    aria-expanded={openSections.duplicates}
                    onClick={() => toggleSection("duplicates")}
                  >
                    {openSections.duplicates ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
                    <div>
                      <h3>Duplicados exactos (SHA-256) · {report.duplicates.length}</h3>
                      <p className="guardian-section-sub">
                        {snapshot?.activeQuarantineKind === "smb"
                          ? `La copia marcada con ✓ se queda en tu PC; las demás se mueven al servidor SMB (${snapshot.activeQuarantineTarget}) liberando espacio en este PC (restaurables 30 días). Por seguridad, los duplicados siempre esperan tu confirmación incluso en modo automático.`
                          : "Por seguridad, los duplicados nunca se mueven solos incluso en modo automático. Para liberar espacio real en tu PC, envíalos a la Papelera de Windows o configura tu carpeta SMB del servidor en Ajustes."}
                      </p>
                    </div>
                  </button>
                  {!isTrialMode && report.duplicates.length > 0 && (() => {
                    const allExtraFiles = report.duplicates.flatMap((group) => {
                      const keepPath = keepPathForGroup(group);
                      return group.files.filter((file) => file.path !== keepPath).map((file) => file.path);
                    });
                    if (allExtraFiles.length === 0) return null;
                    return (
                      <div className="guardian-row-actions">
                        {snapshot?.activeQuarantineKind === "smb" ? (
                          <button
                            type="button"
                            className="cc-btn cc-btn-primary"
                            disabled={busy}
                            onClick={() => setPendingConfirm({
                              kind: "quarantine",
                              title: `Mover todas las copias duplicadas (${allExtraFiles.length} archivos) al servidor SMB`,
                              reason: `Limpieza en lote de ${report.duplicates.length} grupos de duplicados (conservando copia elegida en PC)`,
                              files: allExtraFiles,
                            })}
                          >
                            Mover todos al servidor ({allExtraFiles.length} · {formatBytes(report.summary.duplicateRecoverableBytes)})…
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="cc-btn cc-btn-primary"
                              disabled={busy}
                              onClick={() => setPendingConfirm({
                                kind: "trash-files",
                                title: `Enviar todas las copias duplicadas (${allExtraFiles.length} archivos) a la Papelera de Windows`,
                                reason: `Limpieza en lote de ${report.duplicates.length} grupos de duplicados (conservando copia elegida en PC)`,
                                files: allExtraFiles,
                              })}
                            >
                              Enviar todos a Papelera ({allExtraFiles.length} · {formatBytes(report.summary.duplicateRecoverableBytes)})…
                            </button>
                            <button
                              type="button"
                              className="cc-btn"
                              disabled={busy}
                              onClick={() => setPendingConfirm({
                                kind: "quarantine",
                                title: `Mover todas las copias duplicadas (${allExtraFiles.length} archivos) a cuarentena local`,
                                reason: `Limpieza en lote de ${report.duplicates.length} grupos de duplicados`,
                                files: allExtraFiles,
                              })}
                            >
                              Todos a cuarentena local…
                            </button>
                          </>
                        )}
                      </div>
                    );
                  })()}
                </div>
                {openSections.duplicates && (report.duplicates.length === 0 ? (
                  <div className="guardian-empty">No se encontraron archivos duplicados en las carpetas activas.</div>
                ) : (
                  <div className="guardian-list">
                    {report.duplicates.map((group) => {
                      const keepPath = keepPathForGroup(group);
                      const toMove = group.files.filter((file) => file.path !== keepPath).map((file) => file.path);
                      return (
                        <div key={group.id} className="guardian-dup-group">
                          <div className="guardian-section-header">
                            <div className="guardian-row-title">
                              <span>{group.files[0]?.name}</span>
                              <span className="guardian-badge">{group.files.length} copias · {formatBytes(group.sizeBytes)} c/u</span>
                              <span className="guardian-badge is-good">Recuperable: {formatBytes(group.recoverableBytes)}</span>
                            </div>
                            {!isTrialMode && (
                              <div className="guardian-row-actions">
                                {snapshot?.activeQuarantineKind === "smb" ? (
                                  <button
                                    type="button"
                                    className="cc-btn cc-btn-primary"
                                    disabled={busy || toMove.length === 0}
                                    onClick={() => setPendingConfirm({
                                      kind: "quarantine",
                                      title: `Mover ${toMove.length} copia(s) duplicada(s) al servidor SMB`,
                                      reason: `Duplicado de ${group.files[0]?.name ?? "archivo"} (se queda en tu PC: ${keepPath})`,
                                      files: toMove,
                                    })}
                                  >
                                    Mover {toMove.length} al servidor (libera PC)…
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="cc-btn cc-btn-primary"
                                      disabled={busy || toMove.length === 0}
                                      onClick={() => setPendingConfirm({
                                        kind: "trash-files",
                                        title: `Enviar ${toMove.length} copia(s) duplicada(s) a la Papelera de Windows`,
                                        reason: `Duplicado de ${group.files[0]?.name ?? "archivo"} (se queda en tu PC: ${keepPath})`,
                                        files: toMove,
                                      })}
                                    >
                                      Enviar {toMove.length} a Papelera…
                                    </button>
                                    <button
                                      type="button"
                                      className="cc-btn"
                                      disabled={busy || toMove.length === 0}
                                      onClick={() => setPendingConfirm({
                                        kind: "quarantine",
                                        title: `Mover ${toMove.length} copia(s) duplicada(s) a cuarentena local`,
                                        reason: `Duplicado de ${group.files[0]?.name ?? "archivo"} (se queda en tu PC: ${keepPath})`,
                                        files: toMove,
                                      })}
                                    >
                                      Cuarentena local…
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                          {group.files.map((file) => {
                            const isKept = file.path === keepPath;
                            const isSuggested = file.path === group.suggestedKeepPath;
                            return (
                              <div key={file.path} className="guardian-dup-file">
                                <input
                                  type="radio"
                                  name={`keep-${group.id}`}
                                  checked={isKept}
                                  onChange={() => setDupKeepChoice((prev) => ({ ...prev, [group.id]: file.path }))}
                                />
                                <div className="guardian-row-main">
                                  <div className="guardian-row-title">
                                    <span className={`guardian-badge ${isKept ? "is-good" : "is-warn"}`}>
                                      {isKept
                                        ? "✓ Se queda en tu PC (no se toca)"
                                        : isTrialMode
                                          ? `→ Se movería a ${quarantineDestShort}`
                                          : `→ Irá a ${quarantineDestShort}`}
                                    </span>
                                    {isSuggested && (
                                      <span className="guardian-badge">Sugerida: {group.suggestedKeepReason}</span>
                                    )}
                                  </div>
                                  <span className="guardian-row-path">{file.path}</span>
                                </div>
                                <button
                                  type="button"
                                  className="cc-btn"
                                  title="Mostrar en el Explorador"
                                  onClick={() => void api.revealGuardianPath(file.path)}
                                >
                                  <IconExternalLink size={14} />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </section>

              {/* Archivos sin usar */}
              <section id="guardian-sec-unused" className="guardian-section">
                <div className="guardian-section-header">
                  <button
                    type="button"
                    className="guardian-section-toggle"
                    aria-expanded={openSections.unused}
                    onClick={() => toggleSection("unused")}
                  >
                    {openSections.unused ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
                    <div>
                      <h3>Archivos sin usar (&gt; {settings?.unusedMonths ?? 6} meses) · {report.unusedFiles.length}</h3>
                      <p className="guardian-section-sub">Ordenados por tamaño usando la fecha más reciente entre modificación y acceso.</p>
                    </div>
                  </button>
                  {!isTrialMode && selectedUnused.size > 0 && (
                    <button
                      type="button"
                      className="cc-btn cc-btn-primary"
                      disabled={busy}
                      onClick={() => setPendingConfirm({
                        kind: "quarantine",
                        title: `Mover ${selectedUnused.size} archivo(s) sin usar a ${quarantineDestShort}`,
                        reason: `Archivo sin usar durante más de ${settings?.unusedMonths ?? 6} meses`,
                        files: [...selectedUnused],
                      })}
                    >
                      Mover {selectedUnused.size} a cuarentena…
                    </button>
                  )}
                </div>
                {openSections.unused && (report.unusedFiles.length === 0 ? (
                  <div className="guardian-empty">No se encontraron archivos sin usar más antiguos de {settings?.unusedMonths ?? 6} meses.</div>
                ) : (
                  <div className="guardian-list">
                    {report.unusedFiles.slice(0, 40).map((file) => (
                      <div key={file.path} className="guardian-row">
                        {!isTrialMode && (
                          <input
                            type="checkbox"
                            checked={selectedUnused.has(file.path)}
                            onChange={() => toggleSelection(selectedUnused, setSelectedUnused, file.path)}
                          />
                        )}
                        <div className="guardian-row-main">
                          <div className="guardian-row-title">
                            <span>{file.name}</span>
                            <span className="guardian-badge">{formatBytes(file.sizeBytes)}</span>
                          </div>
                          <span className="guardian-row-path">{file.path}</span>
                          <span className="guardian-row-meta">Última actividad: {formatDate(file.lastActivityMs)}</span>
                        </div>
                        <div className="guardian-row-actions">
                          <button
                            type="button"
                            className="cc-btn"
                            disabled={explaining}
                            onClick={() => void handleExplain({
                              kind: "file",
                              name: file.name,
                              path: file.path,
                              sizeBytes: file.sizeBytes,
                              details: `Sin actividad desde ${formatDate(file.lastActivityMs)}`,
                            })}
                          >
                            <IconSparkles size={14} /> Explicar
                          </button>
                          <button
                            type="button"
                            className="cc-btn"
                            title="Mostrar en el Explorador"
                            onClick={() => void api.revealGuardianPath(file.path)}
                          >
                            <IconExternalLink size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </section>

              {/* Archivos grandes */}
              <section id="guardian-sec-large" className="guardian-section">
                <div className="guardian-section-header">
                  <button
                    type="button"
                    className="guardian-section-toggle"
                    aria-expanded={openSections.large}
                    onClick={() => toggleSection("large")}
                  >
                    {openSections.large ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
                    <div>
                      <h3>Archivos grandes (&ge; {settings?.largeFileMinMb ?? 100} MB) · {report.largeFiles.length}</h3>
                      <p className="guardian-section-sub">Los archivos que más espacio ocupan en tus carpetas escaneadas.</p>
                    </div>
                  </button>
                  {!isTrialMode && selectedLarge.size > 0 && (
                    <button
                      type="button"
                      className="cc-btn cc-btn-primary"
                      disabled={busy}
                      onClick={() => setPendingConfirm({
                        kind: "quarantine",
                        title: `Mover ${selectedLarge.size} archivo(s) grande(s) a ${quarantineDestShort}`,
                        reason: "Archivo grande seleccionado por el usuario",
                        files: [...selectedLarge],
                      })}
                    >
                      Mover {selectedLarge.size} a cuarentena…
                    </button>
                  )}
                </div>
                {openSections.large && (report.largeFiles.length === 0 ? (
                  <div className="guardian-empty">No hay archivos por encima de {settings?.largeFileMinMb ?? 100} MB.</div>
                ) : (
                  <div className="guardian-list">
                    {report.largeFiles.slice(0, 30).map((file) => (
                      <div key={file.path} className="guardian-row">
                        {!isTrialMode && (
                          <input
                            type="checkbox"
                            checked={selectedLarge.has(file.path)}
                            onChange={() => toggleSelection(selectedLarge, setSelectedLarge, file.path)}
                          />
                        )}
                        <div className="guardian-row-main">
                          <div className="guardian-row-title">
                            <span>{file.name}</span>
                            <span className="guardian-badge is-warn">{formatBytes(file.sizeBytes)}</span>
                          </div>
                          <span className="guardian-row-path">{file.path}</span>
                          <span className="guardian-row-meta">Modificado: {formatDate(file.mtimeMs)}</span>
                        </div>
                        <div className="guardian-row-actions">
                          <button
                            type="button"
                            className="cc-btn"
                            title="Mostrar en el Explorador"
                            onClick={() => void api.revealGuardianPath(file.path)}
                          >
                            <IconExternalLink size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </section>

              {/* Programas de inicio */}
              <section id="guardian-sec-startup" className="guardian-section">
                <div className="guardian-section-header">
                  <button
                    type="button"
                    className="guardian-section-toggle"
                    aria-expanded={openSections.startup}
                    onClick={() => toggleSection("startup")}
                  >
                    {openSections.startup ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
                    <div>
                      <h3>Programas de inicio de Windows · {report.startupItems.length}</h3>
                      <p className="guardian-section-sub">Entradas de Registro Run/RunOnce, carpeta Inicio y tareas al iniciar sesión.</p>
                    </div>
                  </button>
                </div>
                {openSections.startup && (report.startupItems.length === 0 ? (
                  <div className="guardian-empty">No se detectaron programas de inicio de usuario o terceros.</div>
                ) : (
                  <div className="guardian-list">
                    {report.startupItems.map((entry) => (
                      <div key={entry.id} className="guardian-row">
                        <div className="guardian-row-main">
                          <div className="guardian-row-title">
                            <span>{entry.name}</span>
                            <span className="guardian-badge">{entry.source}</span>
                            {!entry.enabled && <span className="guardian-badge is-good">Desactivado</span>}
                          </div>
                          <span className="guardian-row-path">{entry.command || entry.location}</span>
                        </div>
                        <div className="guardian-row-actions">
                          <button
                            type="button"
                            className="cc-btn"
                            disabled={explaining}
                            onClick={() => void handleExplain({
                              kind: "startup",
                              name: entry.name,
                              path: entry.command || entry.location,
                              details: `Origen: ${entry.source}`,
                            })}
                          >
                            <IconSparkles size={14} /> Explicar
                          </button>
                          {!isTrialMode && entry.canDisable && entry.enabled && (
                            <button
                              type="button"
                              className="cc-btn"
                              disabled={busy}
                              onClick={() => setPendingConfirm({
                                kind: "disable-startup",
                                entryId: entry.id,
                                name: entry.name,
                                command: entry.command || entry.location,
                              })}
                            >
                              Desactivar inicio…
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </section>

              {/* Procesos en segundo plano */}
              <section id="guardian-sec-processes" className="guardian-section">
                <div className="guardian-section-header">
                  <button
                    type="button"
                    className="guardian-section-toggle"
                    aria-expanded={openSections.processes}
                    onClick={() => toggleSection("processes")}
                  >
                    {openSections.processes ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
                    <div>
                      <h3>Procesos en segundo plano a revisar · {report.suspiciousProcesses.length}</h3>
                      <p className="guardian-section-sub">Solo informativo: nunca mata procesos ni toca servicios de Windows.</p>
                    </div>
                  </button>
                </div>
                {openSections.processes && (report.suspiciousProcesses.length === 0 ? (
                  <div className="guardian-empty">No se detectaron procesos inusuales ni sin firma en rutas temporales/AppData.</div>
                ) : (
                  <div className="guardian-list">
                    {report.suspiciousProcesses.map((proc) => (
                      <div key={`${proc.pid}-${proc.executablePath}`} className="guardian-row">
                        <div className="guardian-row-main">
                          <div className="guardian-row-title">
                            <span>{proc.name}</span>
                            <span className="guardian-badge">PID {proc.pid}</span>
                            <span className="guardian-badge">{proc.memoryMb} MB RAM</span>
                            <span className={`guardian-badge ${proc.signed === "signed" ? "is-good" : "is-warn"}`}>
                              {proc.signed === "signed" ? "Firmado" : proc.signed === "unsigned" ? "Sin firma" : "Firma desconocida"}
                            </span>
                          </div>
                          <span className="guardian-row-path">{proc.executablePath}</span>
                          <span className="guardian-row-meta">
                            {proc.reasons.join(" · ")}{proc.publisher ? ` · Editor: ${proc.publisher}` : ""}
                          </span>
                        </div>
                        <div className="guardian-row-actions">
                          <button
                            type="button"
                            className="cc-btn"
                            disabled={explaining}
                            onClick={() => void handleExplain({
                              kind: "process",
                              name: proc.name,
                              path: proc.executablePath,
                              publisher: proc.publisher ?? proc.signed,
                              details: `${proc.memoryMb} MB RAM. Motivos: ${proc.reasons.join(", ")}`,
                            })}
                          >
                            <IconSparkles size={14} /> Explicar con Chibi
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </section>
            </>
          )}
        </div>
      )}

      {activeTab === "quarantine" && snapshot && (
        <div className="cc-stack">
          <section className="guardian-section">
            <div className="guardian-section-header">
              <div>
                <h3>Archivos en cuarentena ({activeQuarantineItems.length})</h3>
                <p className="guardian-section-sub">
                  Destino activo ({snapshot.activeQuarantineKind === "smb" ? "Servidor SMB" : "Local"}): <code>{snapshot.activeQuarantineTarget}</code>
                </p>
              </div>
              {!isTrialMode && expiredCount > 0 && (
                <button
                  type="button"
                  className="cc-btn"
                  disabled={busy}
                  onClick={() => void runAction(async () => {
                    const res = await api.trashExpiredGuardianItems();
                    setSnapshot(res.snapshot);
                    setNotice(`${res.trashedCount} archivo(s) caducados enviados a la Papelera de Windows.`);
                  })}
                >
                  <IconTrash size={15} /> Enviar {expiredCount} caducados a la Papelera
                </button>
              )}
            </div>
            {activeQuarantineItems.length === 0 ? (
              <div className="guardian-empty">La cuarentena está vacía.</div>
            ) : (
              <div className="guardian-list">
                {activeQuarantineItems.map((item) => {
                  const daysLeft = daysRemaining(item.expiresAt);
                  return (
                    <div key={item.id} className="guardian-row">
                      <div className="guardian-row-main">
                        <div className="guardian-row-title">
                          <span>{item.fileName}</span>
                          <span className="guardian-badge">{formatBytes(item.sizeBytes)}</span>
                          <span className={`guardian-badge ${daysLeft === 0 ? "is-warn" : "is-good"}`}>
                            {daysLeft === 0 ? "Caducado (listo para Papelera)" : `${daysLeft} días restantes`}
                          </span>
                        </div>
                        <span className="guardian-row-path">Origen: {item.originalPath}</span>
                        <span className="guardian-row-meta">
                          En cuarentena desde {formatDate(item.quarantinedAt)} · {item.reason}
                        </span>
                      </div>
                      <div className="guardian-row-actions">
                        <button
                          type="button"
                          className="cc-btn cc-btn-primary"
                          disabled={busy}
                          onClick={() => void runAction(async () => {
                            const res = await api.restoreGuardianItem(item.id);
                            setSnapshot(res.snapshot);
                            setNotice(`Restaurado correctamente en ${res.restoredPath}`);
                          })}
                        >
                          <IconRotateClockwise size={14} /> Restaurar
                        </button>
                        {!isTrialMode && (
                          <>
                            <button
                              type="button"
                              className="cc-btn"
                              disabled={busy}
                              onClick={() => void runAction(async () => {
                                const next = await api.trashGuardianItem(item.id);
                                setSnapshot(next);
                                setNotice(`${item.fileName} enviado a la Papelera de Windows.`);
                              })}
                            >
                              <IconTrash size={14} /> Papelera
                            </button>
                            <button
                              type="button"
                              className="cc-btn"
                              disabled={busy}
                              onClick={() => {
                                setDoubleConfirmChecked(false);
                                setPendingConfirm({ kind: "permanent-delete", item });
                              }}
                            >
                              Borrar definitivo…
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === "history" && snapshot && (
        <div className="cc-stack">
          {snapshot.disabledStartups.length > 0 && (
            <section className="guardian-section">
              <div className="guardian-section-header">
                <h3>Programas de inicio desactivados ({snapshot.disabledStartups.length})</h3>
              </div>
              <div className="guardian-list">
                {snapshot.disabledStartups.map((backup) => (
                  <div key={backup.id} className="guardian-row">
                    <div className="guardian-row-main">
                      <div className="guardian-row-title">
                        <span>{backup.name}</span>
                        <span className="guardian-badge">{backup.source}</span>
                      </div>
                      <span className="guardian-row-meta">Desactivado el {formatDate(backup.disabledAt)}</span>
                    </div>
                    <button
                      type="button"
                      className="cc-btn cc-btn-primary"
                      disabled={busy}
                      onClick={() => void runAction(async () => {
                        const next = await api.restoreGuardianStartup(backup.id);
                        setSnapshot(next);
                        setNotice(`Reactivado "${backup.name}" en el inicio de Windows.`);
                      })}
                    >
                      <IconRotateClockwise size={14} /> Reactivar
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="guardian-section">
            <div className="guardian-section-header">
              <div>
                <h3>Historial de acciones ({snapshot.history.length})</h3>
                <p className="guardian-section-sub">Registro completo de escaneos, cuarentenas, restauraciones y cambios de inicio.</p>
              </div>
            </div>
            {snapshot.history.length === 0 ? (
              <div className="guardian-empty">Aún no hay acciones registradas.</div>
            ) : (
              <div className="guardian-list">
                {snapshot.history.map((entry) => {
                  const canRestoreFile = entry.quarantineId
                    && activeQuarantineItems.some((item) => item.id === entry.quarantineId);
                  const canRestoreStartup = entry.startupBackupId
                    && snapshot.disabledStartups.some((item) => item.id === entry.startupBackupId);
                  return (
                    <div key={entry.id} className="guardian-row">
                      <div className="guardian-row-main">
                        <div className="guardian-row-title">
                          <span className="guardian-badge">{entry.action}</span>
                          <span className="guardian-badge">{entry.mode}</span>
                          <span className={`guardian-badge ${entry.status === "error" ? "is-danger" : "is-good"}`}>
                            {entry.status}
                          </span>
                          <span className="guardian-row-meta">{formatDate(entry.timestamp)}</span>
                        </div>
                        <span className="guardian-row-path">{entry.targetPath}</span>
                        {entry.destinationPath && (
                          <span className="guardian-row-path">→ {entry.destinationPath}</span>
                        )}
                        <span className="guardian-row-meta">
                          {entry.detail}{entry.error ? ` (${entry.error})` : ""}
                        </span>
                      </div>
                      <div className="guardian-row-actions">
                        {canRestoreFile && entry.quarantineId && (
                          <button
                            type="button"
                            className="cc-btn"
                            disabled={busy}
                            onClick={() => void runAction(async () => {
                              const res = await api.restoreGuardianItem(entry.quarantineId!);
                              setSnapshot(res.snapshot);
                              setNotice(`Restaurado en ${res.restoredPath}`);
                            })}
                          >
                            <IconRotateClockwise size={14} /> Restaurar
                          </button>
                        )}
                        {canRestoreStartup && entry.startupBackupId && (
                          <button
                            type="button"
                            className="cc-btn"
                            disabled={busy}
                            onClick={() => void runAction(async () => {
                              const next = await api.restoreGuardianStartup(entry.startupBackupId!);
                              setSnapshot(next);
                              setNotice("Programa de inicio reactivado.");
                            })}
                          >
                            <IconRotateClockwise size={14} /> Reactivar
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === "settings" && settings && snapshot && (
        <GuardianSettingsTab
          settings={settings}
          localQuarantineDir={snapshot.localQuarantineDir}
          busy={busy}
          onPatch={handlePatchSettings}
          onPickFolder={async () => (await api.pickGuardianFolder()).path}
          onTestSmb={(smbPath) => api.testGuardianSmb(smbPath)}
        />
      )}
    </div>
  );
}
