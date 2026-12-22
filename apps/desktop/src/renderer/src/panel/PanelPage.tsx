import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  IconActivity,
  IconAlertTriangle,
  IconArrowRight,
  IconBolt,
  IconBook2,
  IconCpu,
  IconDeviceGamepad2,
  IconDeviceTv,
  IconFocus2,
  IconHeart,
  IconHistory,
  IconMessageCircle,
  IconPaw,
  IconPuzzle,
  IconRefresh,
  IconShieldCheck,
  IconStar,
  IconX,
} from "@tabler/icons-react";

import logoUrl from "../../../../assets/openpets-logo.webp";
import type { GuardianSnapshot } from "../../../guardian/guardian-contract.js";
import type { ChibiModeId, ChibiModeSnapshot } from "../../../modes/chibi-modes-contract.js";
import type {
  ControlCenterApi,
  ControlCenterArchivedMessage,
  ControlCenterPanelSummary,
  ControlCenterPetsStateSnapshot,
  ControlCenterPluginSnapshot,
} from "../../../ipc/control-center-ipc-contract.js";
import type { CompanionSnapshot } from "../../../state/companion-state.js";
import { Button } from "../components/ui/Button.js";
import { useI18n } from "../i18n.js";
import type { ShellRoute } from "../shell/AppShell.js";
import { PageHeader, PageNotice } from "../shell/page-kit.js";
import {
  buildCompanionActivityList,
  buildReactionMix,
  resolveLatestActivityTimestamp,
  resolveMostActiveCompanion,
  summarizeRecentConversations,
  type ReactionMixEntry,
} from "./panel-helpers.js";
import "./panel-page.css";

export type PanelPageApi = Pick<
  ControlCenterApi,
  | "getPanelSummary"
  | "getChibiMode"
  | "setChibiMode"
  | "setChibiModeOptions"
  | "checkServerHealthNow"
  | "setServerHealthMonitorEnabled"
  | "dismissPluginErrorNotice"
  | "getCompanions"
  | "getPetsState"
  | "getConversationHistory"
  | "getGuardianSnapshot"
  | "getPluginsSnapshot"
  | "onDashboardRefresh"
  | "onCompanionsRefresh"
  | "onProvidersRefresh"
  | "onPluginsRefresh"
  | "onGuardianSnapshotChanged"
>;

function formatDateTime(timestamp: number, locale: string): string {
  return new Date(timestamp).toLocaleString(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function ReactionDonut({
  entries,
  total,
}: {
  readonly entries: readonly ReactionMixEntry[];
  readonly total: number;
}) {
  const radius = 32;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <svg className="panel-donut-svg" viewBox="0 0 84 84" aria-hidden="true">
      <circle
        cx="42"
        cy="42"
        r={radius}
        fill="none"
        stroke="var(--cc-line)"
        strokeWidth="9"
      />
      {entries.map((entry) => {
        const dash = Math.max(2, entry.share * circumference);
        const currentOffset = offset;
        offset += entry.share * circumference;
        return (
          <circle
            key={entry.key}
            cx="42"
            cy="42"
            r={radius}
            fill="none"
            stroke={entry.color}
            strokeWidth="9"
            strokeDasharray={`${dash} ${circumference}`}
            strokeDashoffset={-currentOffset}
            transform="rotate(-90 42 42)"
          />
        );
      })}
      <text
        x="42"
        y="40"
        textAnchor="middle"
        fill="var(--cc-ink)"
        fontSize="16"
        fontWeight="800"
      >
        {total}
      </text>
      <text
        x="42"
        y="53"
        textAnchor="middle"
        fill="var(--cc-muted)"
        fontSize="8"
        fontWeight="700"
      >
        REACCIONES
      </text>
    </svg>
  );
}

/**
 * Chibi Desk home Panel inspired by OpenPets 4: hero companion banner,
 * stat cards, activity breakdown, recent assistant conversations, and
 * live system status (Strata, PC Guardian, active plugins).
 */
export function PanelPage({
  api,
  onNavigate,
  onOpenAssistantProviders,
  onOpenAssistantHistory,
  onOpenLocalAiSetup,
}: {
  readonly api: PanelPageApi;
  readonly onNavigate: (route: ShellRoute) => void;
  readonly onOpenAssistantProviders: () => void;
  readonly onOpenAssistantHistory: () => void;
  readonly onOpenLocalAiSetup?: () => void;
}) {
  const { locale } = useI18n();
  const [summary, setSummary] = useState<ControlCenterPanelSummary | null>(null);
  const [companions, setCompanions] = useState<CompanionSnapshot | null>(null);
  const [petsState, setPetsState] = useState<ControlCenterPetsStateSnapshot | null>(null);
  const [history, setHistory] = useState<readonly ControlCenterArchivedMessage[]>([]);
  const [guardian, setGuardian] = useState<GuardianSnapshot | null>(null);
  const [pluginsSnapshot, setPluginsSnapshot] = useState<ControlCenterPluginSnapshot | null>(null);
  const [modeSnapshot, setModeSnapshot] = useState<ChibiModeSnapshot | null>(null);
  const [switchingMode, setSwitchingMode] = useState<ChibiModeId | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const loadAll = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const [nextSummary, nextCompanions, nextPets, nextHistory, nextGuardian, nextPlugins, nextMode] = await Promise.all([
        api.getPanelSummary(),
        api.getCompanions(),
        api.getPetsState(),
        api.getConversationHistory().catch(() => [] as readonly ControlCenterArchivedMessage[]),
        api.getGuardianSnapshot().catch(() => null),
        api.getPluginsSnapshot().catch(() => null),
        api.getChibiMode().catch(() => null),
      ]);
      setSummary(nextSummary);
      setCompanions(nextCompanions);
      setPetsState(nextPets);
      setHistory(nextHistory);
      setGuardian(nextGuardian);
      setPluginsSnapshot(nextPlugins);
      if (nextMode) setModeSnapshot(nextMode);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [api]);

  const handleSelectMode = useCallback(async (modeId: ChibiModeId) => {
    if (switchingMode) return;
    setSwitchingMode(modeId);
    try {
      const next = await api.setChibiMode(modeId);
      setModeSnapshot(next);
      void loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingMode(null);
    }
  }, [api, loadAll, switchingMode]);

  const handleToggleHidePetInQuietModes = useCallback(async (checked: boolean) => {
    try {
      const next = await api.setChibiModeOptions({ hidePetInQuietModes: checked });
      setModeSnapshot(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (!summary?.systemResources || summary.systemResources.gpuPercent !== null) return;
    const timer = window.setTimeout(() => {
      void api.getPanelSummary().then((next) => setSummary(next)).catch(() => undefined);
    }, 3_500);
    return () => window.clearTimeout(timer);
  }, [api, summary?.systemResources?.gpuPercent]);

  useEffect(() => {
    const refresh = () => { void loadAll(false); };
    const unsubDashboard = api.onDashboardRefresh?.(refresh);
    const unsubCompanions = api.onCompanionsRefresh?.(refresh);
    const unsubProviders = api.onProvidersRefresh?.(refresh);
    const unsubPlugins = api.onPluginsRefresh?.(refresh);
    const unsubGuardian = api.onGuardianSnapshotChanged?.((snapshot) => setGuardian(snapshot));
    return () => {
      unsubDashboard?.();
      unsubCompanions?.();
      unsubProviders?.();
      unsubPlugins?.();
      unsubGuardian?.();
    };
  }, [api, loadAll]);

  const primaryCompanion = useMemo(
    () => companions?.companions.find((c) => c.id === companions.primaryCompanionId) ?? companions?.companions[0] ?? null,
    [companions],
  );

  const petNamesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const pet of petsState?.pets.installed ?? []) {
      map.set(pet.id, pet.displayName);
    }
    for (const companion of companions?.companions ?? []) {
      if (companion.petId) map.set(companion.petId, companion.displayName);
      map.set(companion.id, companion.displayName);
    }
    return map;
  }, [petsState, companions]);

  const primaryName = primaryCompanion?.displayName || "Chibi";
  const primaryPetId = primaryCompanion?.petId || petsState?.preferences.defaultPetId || "chibi-cat-motion";

  const reactionMix = useMemo(
    () => buildReactionMix(summary?.activity.reactionCounts ?? {}),
    [summary],
  );
  const companionBars = useMemo(
    () => buildCompanionActivityList(
      summary?.activity.perPetActivityCounts ?? {},
      petNamesById,
      { id: primaryPetId, name: primaryName },
    ),
    [summary, petNamesById, primaryPetId, primaryName],
  );
  const mostActive = useMemo(
    () => resolveMostActiveCompanion(summary?.activity.perPetActivityCounts ?? {}, petNamesById, primaryName),
    [summary, petNamesById, primaryName],
  );
  const recentConversations = useMemo(
    () => summarizeRecentConversations(history, 4),
    [history],
  );
  const latestActivityAt = useMemo(
    () => resolveLatestActivityTimestamp(summary, recentConversations),
    [summary, recentConversations],
  );

  const activePlugins = useMemo(
    () => (pluginsSnapshot?.plugins ?? []).filter((plugin) => plugin.enabled && !plugin.brokenReason),
    [pluginsSnapshot],
  );
  const totalPlugins = pluginsSnapshot?.plugins.length ?? 0;
  const installedPetsCount = petsState?.pets.installed.length ?? companions?.companions.length ?? 0;

  const brain = summary?.brain;
  const serverMonitor = summary?.serverMonitor;
  const systemResources = summary?.systemResources;
  const pluginErrors = summary?.pluginErrors ?? [];
  const brainStatusClass = !brain?.configured ? "warn" : brain.connected ? "ok" : "off";
  const brainStatusLabel = !brain?.configured
    ? "Sin configurar"
    : brain.connected
      ? `Conectado${brain.latencyMs ? ` · ${brain.latencyMs} ms` : ""}`
      : "Desconectado";

  const lastScan = guardian?.lastReport;
  const activeQuarantineCount = (guardian?.quarantineItems ?? []).filter((item) => item.status === "quarantined").length;
  const guardianStatusClass = guardian?.scanning ? "warn" : lastScan ? "ok" : "warn";
  const guardianStatusLabel = guardian?.scanning
    ? "Escaneando…"
    : lastScan
      ? `${lastScan.totalFilesScanned.toLocaleString(locale)} archivos`
      : "Sin escaneos";
  const guardianDetail = lastScan
    ? `Último escaneo: ${formatDateTime(lastScan.scannedAt, locale)} · ${activeQuarantineCount} en cuarentena`
    : "Lanza tu primer escaneo para revisar Descargas y Escritorio";

  const activePluginPreview = activePlugins.length > 0
    ? activePlugins.slice(0, 3).map((p) => p.name).join(", ") + (activePlugins.length > 3 ? ` +${activePlugins.length - 3}` : "")
    : "Ningún plugin activo";

  return (
    <div className="panel-page">
      <PageHeader
        title="Panel"
        description="Resumen de Chibi, tu actividad reciente y el estado de Strata, Guardián del PC y plugins."
        actions={(
          <Button
            variant="secondary"
            size="compact"
            disabled={refreshing}
            onClick={() => void loadAll(true)}
          >
            <IconRefresh size={14} />
            {refreshing ? "Actualizando…" : "Actualizar"}
          </Button>
        )}
      />

      {error && <PageNotice tone="error">{error}</PageNotice>}

      <section className="panel-hero" aria-label="Compañero principal">
        <div className="panel-hero-copy">
          <span className="panel-hero-eyebrow">Compañero principal</span>
          <h2 className="panel-hero-title">{primaryName}</h2>
          <p className="panel-hero-subtitle">
            Listo para ayudarte en tu escritorio con Strata y el Guardián del PC.
          </p>
          <div className="panel-hero-actions">
            <button
              type="button"
              className="panel-hero-btn primary"
              onClick={() => onNavigate("pets")}
            >
              Cambiar mascota
            </button>
            <button
              type="button"
              className="panel-hero-btn"
              onClick={() => onNavigate("assistant")}
            >
              Abrir Asistente
            </button>
          </div>
        </div>
        <div className="panel-hero-avatar">
          <img src={logoUrl} alt={primaryName} />
        </div>
      </section>

      {modeSnapshot && (() => {
        const activeDef = modeSnapshot.modes.find((m) => m.id === modeSnapshot.activeMode) ?? modeSnapshot.modes[0];
        const renderModeIcon = (id: ChibiModeId) => {
          switch (id) {
            case "focus": return <IconFocus2 size={16} />;
            case "study": return <IconBook2 size={16} />;
            case "game": return <IconDeviceGamepad2 size={16} />;
            case "media": return <IconDeviceTv size={16} />;
            default: return <IconPaw size={16} />;
          }
        };
        return (
          <section className="panel-card panel-modes-card" aria-label="Modo activo de Chibi">
            <div className="panel-card-head">
              <div className="panel-card-title">
                <IconBolt />
                <span>Modo activo</span>
              </div>
              <span className="panel-pill ok">
                <span className="panel-pill-dot" />
                {activeDef?.label ?? "Normal"}
              </span>
            </div>
            <div className="panel-modes-grid" role="radiogroup" aria-label="Modos de Chibi">
              {modeSnapshot.modes.map((mode) => {
                const isActive = mode.id === modeSnapshot.activeMode;
                const isBusy = switchingMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    disabled={Boolean(switchingMode)}
                    className={`panel-mode-btn${isActive ? " is-active" : ""}`}
                    onClick={() => void handleSelectMode(mode.id)}
                  >
                    <span className="panel-mode-btn-head">
                      <span className="panel-mode-icon">{renderModeIcon(mode.id)}</span>
                      <span className="panel-mode-name">{isBusy ? "Aplicando…" : mode.shortLabel}</span>
                    </span>
                    <span className="panel-mode-summary">{mode.summary}</span>
                  </button>
                );
              })}
            </div>
            {activeDef && (
              <div className="panel-modes-foot">
                <span className="panel-modes-desc">{activeDef.description}</span>
                {activeDef.hidePetOptional && (
                  <label className="panel-modes-toggle">
                    <input
                      type="checkbox"
                      checked={modeSnapshot.hidePetInQuietModes}
                      onChange={(event) => void handleToggleHidePetInQuietModes(event.target.checked)}
                    />
                    <span>Ocultar a {primaryName} en Juego y Series</span>
                  </label>
                )}
              </div>
            )}
          </section>
        );
      })()}

      <section className="panel-stats-grid" aria-label="Estadísticas">
        <article className="panel-stat-card">
          <div className="panel-stat-head">
            <span className="panel-stat-icon"><IconMessageCircle /></span>
            <span>Mensajes del asistente</span>
          </div>
          <div className="panel-stat-value">{loading ? "—" : history.length}</div>
          <div className="panel-stat-sub">
            {recentConversations.length > 0
              ? `${recentConversations.length} conversación(es) reciente(s) con ${primaryName}`
              : `Globos enviados: ${summary?.activity.messagesSent ?? 0}`}
          </div>
        </article>

        <article className="panel-stat-card">
          <div className="panel-stat-head">
            <span className="panel-stat-icon"><IconHeart /></span>
            <span>Reacciones y animaciones</span>
          </div>
          <div className="panel-stat-value">{loading ? "—" : (summary?.activity.reactionsSent ?? 0)}</div>
          <div className="panel-stat-sub">Total de animaciones y gestos activados</div>
        </article>

        <article className="panel-stat-card">
          <div className="panel-stat-head">
            <span className="panel-stat-icon"><IconStar /></span>
            <span>Mascota más activa</span>
          </div>
          <div className="panel-stat-value">{loading ? "—" : mostActive.name}</div>
          <div className="panel-stat-sub">
            {mostActive.count > 0
              ? `${mostActive.count} actividad(es) registrada(s)`
              : "Compañero principal en el escritorio"}
          </div>
        </article>
      </section>

      <div className="panel-main-grid">
        <div className="panel-col">
          <section className="panel-card" aria-label="Resumen de actividad">
            <div className="panel-card-head">
              <div className="panel-card-title">
                <IconActivity />
                <span>Resumen de actividad</span>
              </div>
            </div>

            <div>
              <div className="panel-section-label">Reacciones principales</div>
              {reactionMix.length === 0 ? (
                <div className="panel-empty">
                  Todavía no hay reacciones registradas. Interactúa o chatea con {primaryName} para ver el resumen aquí.
                </div>
              ) : (
                <div className="panel-chip-row">
                  {reactionMix.map((entry) => (
                    <span key={entry.key} className="panel-chip">
                      <strong>{entry.count}</strong>
                      <span>{entry.label}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="panel-activity-split">
              <div className="panel-subcard">
                <div className="panel-subcard-head">
                  <span>Mezcla de reacciones</span>
                  <span>{summary?.activity.reactionsSent ?? 0} en total</span>
                </div>
                <div className="panel-donut-wrap">
                  <ReactionDonut
                    entries={reactionMix}
                    total={summary?.activity.reactionsSent ?? 0}
                  />
                  <div className="panel-donut-legend">
                    {reactionMix.length === 0 ? (
                      <span className="panel-empty">Sin datos aún</span>
                    ) : (
                      reactionMix.slice(0, 4).map((entry) => (
                        <div key={entry.key} className="panel-legend-row">
                          <span className="panel-legend-label">
                            <span
                              className="panel-legend-dot"
                              style={{ background: entry.color }}
                            />
                            {entry.label}
                          </span>
                          <strong>{entry.count}</strong>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              <div className="panel-subcard">
                <div className="panel-subcard-head">
                  <span>Compañeros principales</span>
                  <span>Más activos</span>
                </div>
                <div className="panel-bars">
                  {companionBars.map((item) => (
                    <div key={item.petId} className="panel-bar-item">
                      <div className="panel-bar-head">
                        <span>{item.name}</span>
                        <strong>{item.count}</strong>
                      </div>
                      <div className="panel-bar-track">
                        <div
                          className="panel-bar-fill"
                          style={{ width: `${item.percent}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="panel-last-activity">
              <span>Última actividad:</span>
              <strong>
                {latestActivityAt ? formatDateTime(latestActivityAt, locale) : "Sin actividad reciente"}
              </strong>
            </div>
          </section>

          <section className="panel-card" aria-label="Conversaciones recientes">
            <div className="panel-card-head">
              <div className="panel-card-title">
                <IconHistory />
                <span>Conversaciones recientes</span>
              </div>
              <button
                type="button"
                className="panel-link-btn"
                onClick={onOpenAssistantHistory}
              >
                Ver historial completo
                <IconArrowRight size={14} />
              </button>
            </div>

            {recentConversations.length === 0 ? (
              <div className="panel-empty">
                Aún no hay conversaciones guardadas con {primaryName}. Haz clic en el botón de chat junto a {primaryName} para empezar una.
              </div>
            ) : (
              <div className="panel-conv-list">
                {recentConversations.map((conv) => (
                  <button
                    key={conv.conversationId}
                    type="button"
                    className="panel-conv-item"
                    onClick={onOpenAssistantHistory}
                  >
                    <div className="panel-conv-top">
                      <span>{formatDateTime(conv.updatedAt, locale)}</span>
                      <span>{conv.messageCount} mensajes</span>
                    </div>
                    <div className="panel-conv-user">Tú: {conv.userPreview}</div>
                    <div className="panel-conv-reply">{primaryName}: {conv.assistantPreview}</div>
                    <div className="panel-conv-footer">
                      <span>Abrir conversación completa en Historial</span>
                      <IconArrowRight size={13} />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="panel-col">
          <section className="panel-card" aria-label="Estado del sistema">
            <div className="panel-card-head">
              <div className="panel-card-title">
                <IconBolt />
                <span>Estado del sistema</span>
              </div>
              {onOpenLocalAiSetup && (
                <button
                  type="button"
                  className="panel-link-btn"
                  onClick={onOpenLocalAiSetup}
                >
                  Asistente IA
                </button>
              )}
            </div>

            <div className="panel-status-list">
              <button
                type="button"
                className="panel-status-row"
                onClick={onOpenAssistantProviders}
              >
                <div className="panel-status-left">
                  <span className="panel-status-icon"><IconCpu /></span>
                  <div className="panel-status-copy">
                    <span className="panel-status-name">{brain?.label || "Strata (IA local)"}</span>
                    <span className="panel-status-detail">
                      {brain?.error
                        ? brain.error
                        : (brain?.model || brain?.baseUrl || "Configura tu servidor en Asistente > Proveedores")}
                    </span>
                  </div>
                </div>
                <span className={`panel-pill ${brainStatusClass}`}>
                  <span className="panel-pill-dot" />
                  {brainStatusLabel}
                </span>
              </button>

              <div
                className="panel-status-row"
                style={{ cursor: "default", flexDirection: "column", alignItems: "stretch", gap: 8 }}
              >
                <div className="panel-status-left">
                  <span className="panel-status-icon"><IconActivity /></span>
                  <div className="panel-status-copy">
                    <span className="panel-status-name">Monitor «Estado del servidor» (/health)</span>
                    <span className="panel-status-detail">
                      {serverMonitor?.enabled === false
                        ? "Pausado — no mostrará nubecitas ⚠ / ✓ sobre Chibi."
                        : serverMonitor?.checkedAt
                          ? `Última comprobación: ${formatDateTime(serverMonitor.checkedAt, locale)} · Avisos ⚠ / ✓ cada ${Math.max(1, Math.round(serverMonitor.intervalMs / 60_000))} min`
                          : "Comprueba /health automáticamente y avisa con ⚠ o ✓ sobre Chibi."}
                    </span>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={refreshing}
                    onClick={() => {
                      void api.checkServerHealthNow()
                        .then(() => loadAll(true))
                        .catch(() => undefined);
                    }}
                  >
                    Comprobar
                  </Button>
                  <Button
                    variant="secondary"
                    size="compact"
                    onClick={() => {
                      const nextEnabled = serverMonitor?.enabled === false;
                      void api.setServerHealthMonitorEnabled(nextEnabled)
                        .then(() => loadAll(false))
                        .catch(() => undefined);
                    }}
                  >
                    {serverMonitor?.enabled === false ? "Activar" : "Pausar"}
                  </Button>
                </div>
              </div>

              {systemResources && (
                <div className="panel-resources-card" aria-label="Recursos del equipo">
                  <div className="panel-resources-head">
                    <span className="panel-status-name">Recursos del PC (CPU · RAM · GPU)</span>
                    <button
                      type="button"
                      className="panel-link-btn"
                      onClick={() => onNavigate("plugins")}
                    >
                      Ajustar
                    </button>
                  </div>
                  <div className="panel-resources-grid">
                    {[
                      { key: "cpu", label: "CPU", value: systemResources.cpuPercent },
                      { key: "ram", label: "RAM", value: systemResources.ramPercent },
                      { key: "gpu", label: "GPU", value: systemResources.gpuPercent ?? null },
                      ...(systemResources.diskUsedPercent !== null && systemResources.diskUsedPercent !== undefined
                        ? [{ key: "disk", label: "Disco", value: systemResources.diskUsedPercent }]
                        : []),
                    ].map((meter) => {
                      const tone = meter.value === null
                        ? "muted"
                        : meter.value >= 90
                          ? "red"
                          : meter.value >= 70
                            ? "amber"
                            : "green";
                      return (
                        <div key={meter.key} className="panel-resource-meter">
                          <div className="panel-resource-top">
                            <span>{meter.label}</span>
                            <strong>{meter.value === null ? "N/D" : `${meter.value}%`}</strong>
                          </div>
                          <div className="panel-bar-track">
                            <div
                              className={`panel-resource-fill tone-${tone}`}
                              style={{ width: `${meter.value === null ? 0 : Math.min(100, Math.max(0, meter.value))}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <button
                type="button"
                className="panel-status-row"
                onClick={() => onNavigate("guardian")}
              >
                <div className="panel-status-left">
                  <span className="panel-status-icon"><IconShieldCheck /></span>
                  <div className="panel-status-copy">
                    <span className="panel-status-name">Guardián del PC</span>
                    <span className="panel-status-detail">{guardianDetail}</span>
                  </div>
                </div>
                <span className={`panel-pill ${guardianStatusClass}`}>
                  <span className="panel-pill-dot" />
                  {guardianStatusLabel}
                </span>
              </button>

              <button
                type="button"
                className="panel-status-row"
                onClick={() => onNavigate("plugins")}
              >
                <div className="panel-status-left">
                  <span className="panel-status-icon"><IconPuzzle /></span>
                  <div className="panel-status-copy">
                    <span className="panel-status-name">Plugins activos</span>
                    <span className="panel-status-detail">{activePluginPreview}</span>
                  </div>
                </div>
                <span className={`panel-pill ${activePlugins.length > 0 ? "ok" : ""}`}>
                  {activePlugins.length}/{totalPlugins} activos
                </span>
              </button>

              <button
                type="button"
                className="panel-status-row"
                onClick={() => onNavigate("pets")}
              >
                <div className="panel-status-left">
                  <span className="panel-status-icon"><IconPaw /></span>
                  <div className="panel-status-copy">
                    <span className="panel-status-name">Mascotas</span>
                    <span className="panel-status-detail">Principal: {primaryName}</span>
                  </div>
                </div>
                <span className="panel-pill">
                  {installedPetsCount} instalada(s)
                </span>
              </button>
            </div>

            {pluginErrors.length > 0 && (
              <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, fontWeight: 700, color: "#fca5a5" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <IconAlertTriangle size={14} />
                    Avisos de plugins ({pluginErrors.length})
                  </span>
                  <button
                    type="button"
                    className="panel-link-btn"
                    onClick={() => onNavigate("plugins")}
                  >
                    Ver en Plugins
                  </button>
                </div>
                {pluginErrors.slice(0, 3).map((notice) => (
                  <div
                    key={notice.id}
                    style={{
                      background: "rgba(239, 68, 68, 0.12)",
                      border: "1px solid rgba(248, 113, 113, 0.35)",
                      borderRadius: 10,
                      padding: "10px 12px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: 10,
                    }}
                  >
                    <div style={{ fontSize: 12.5, lineHeight: 1.4 }}>
                      <div style={{ fontWeight: 700, color: "#fecaca" }}>
                        {notice.pluginName} · {notice.title}
                      </div>
                      <div style={{ marginTop: 2 }}>{notice.message}</div>
                    </div>
                    <button
                      type="button"
                      className="cc-icon-button"
                      aria-label="Descartar aviso"
                      onClick={() => {
                        void api.dismissPluginErrorNotice(notice.id)
                          .then(() => loadAll(false))
                          .catch(() => undefined);
                      }}
                    >
                      <IconX size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="panel-version-foot">
              <span>VERSIÓN</span>
              <strong>Chibi Desk v{summary?.appVersion ?? "0.3.0"}</strong>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
