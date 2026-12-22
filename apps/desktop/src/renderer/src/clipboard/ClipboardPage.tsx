import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  IconCheck,
  IconClipboardList,
  IconCopy,
  IconPlayerPause,
  IconPlayerPlay,
  IconSearch,
  IconTrash,
  IconX,
} from "@tabler/icons-react";

import type { ClipboardHistorySnapshot } from "../../../clipboard/clipboard-history-contract.js";
import type { ControlCenterApi } from "../../../ipc/control-center-ipc-contract.js";
import { Button } from "../components/ui/Button.js";
import { useI18n } from "../i18n.js";
import { PageHeader, PageNotice } from "../shell/page-kit.js";
import "./clipboard-page.css";

export type ClipboardPageApi = Pick<
  ControlCenterApi,
  | "getClipboardSnapshot"
  | "copyClipboardItem"
  | "deleteClipboardItem"
  | "setClipboardPaused"
  | "clearClipboardHistory"
  | "onClipboardSnapshotChanged"
>;

function formatTime(timestamp: number, locale: string): string {
  return new Date(timestamp).toLocaleString(locale, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function ClipboardPage({ api }: { readonly api: ClipboardPageApi }) {
  const { locale } = useI18n();
  const [snapshot, setSnapshot] = useState<ClipboardHistorySnapshot | null>(null);
  const [query, setQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const loadSnapshot = useCallback(async () => {
    try {
      const next = await api.getClipboardSnapshot();
      setSnapshot(next);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    return api.onClipboardSnapshotChanged((next) => {
      setSnapshot(next);
    });
  }, [api]);

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), 1_600);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const items = snapshot?.items ?? [];
  const paused = snapshot?.paused === true;
  const maxItems = snapshot?.maxItems ?? 20;
  const copyShortcut = snapshot?.copyShortcut ?? "Ctrl+C";

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.text.toLowerCase().includes(q));
  }, [items, query]);

  const handleCopy = async (id: string) => {
    try {
      const next = await api.copyClipboardItem(id);
      setSnapshot(next);
      setCopiedId(id);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const next = await api.deleteClipboardItem(id);
      setSnapshot(next);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTogglePaused = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await api.setClipboardPaused(!paused);
      setSnapshot(next);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (busy || items.length === 0) return;
    setBusy(true);
    try {
      const next = await api.clearClipboardHistory();
      setSnapshot(next);
      setQuery("");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="clipboard-page">
      <PageHeader
        title="Portapapeles"
        description={`Cada ${copyShortcut} se guarda aquí automáticamente (máximo ${maxItems}; el más antiguo se borra solo). También puedes verlo y volver a copiar desde el menú de Chibi.`}
        actions={(
          <div className="clipboard-header-actions">
            <Button
              variant="secondary"
              size="compact"
              disabled={busy}
              onClick={() => void handleTogglePaused()}
            >
              {paused ? <IconPlayerPlay size={14} /> : <IconPlayerPause size={14} />}
              {paused ? "Reanudar" : "Pausar"}
            </Button>
            <Button
              variant="danger"
              size="compact"
              disabled={busy || items.length === 0}
              onClick={() => void handleClear()}
            >
              <IconTrash size={14} />
              Borrar historial
            </Button>
          </div>
        )}
      />

      {error && <PageNotice tone="error">{error}</PageNotice>}

      <section className="clipboard-toolbar">
        <div className="clipboard-status-group">
          <span className={`clipboard-pill ${paused ? "paused" : "active"}`}>
            <span className="clipboard-pill-dot" />
            {paused ? "Historial pausado" : `Guardando ${copyShortcut}`}
          </span>
          <span className="clipboard-counter">
            {items.length} / {maxItems} elementos
          </span>
        </div>

        <label className="clipboard-search" aria-label="Buscar en el portapapeles">
          <IconSearch size={15} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filtrar textos copiados…"
          />
        </label>
      </section>

      {paused && (
        <PageNotice tone="warning">
          El historial del portapapeles está pausado. Lo que copies con Ctrl+C no se guardará hasta que pulses «Reanudar».
        </PageNotice>
      )}

      {snapshot?.waylandWarning && (
        <PageNotice tone="warning">
          {snapshot.waylandWarning}
        </PageNotice>
      )}

      {snapshot?.platformNote && (
        <PageNotice tone="warning">
          {snapshot.platformNote}
        </PageNotice>
      )}

      {items.length === 0 ? (
        <section className="clipboard-empty">
          <div className="clipboard-empty-icon">
            <IconClipboardList size={28} />
          </div>
          <h3>Todavía no hay nada en el portapapeles</h3>
          <p>
            Copia cualquier texto con <strong>Ctrl+C</strong> y aparecerá aquí al instante. Se guardan los últimos {maxItems} elementos solo en tu equipo.
          </p>
        </section>
      ) : filteredItems.length === 0 ? (
        <section className="clipboard-empty">
          <h3>Sin coincidencias</h3>
          <p>No hay ningún texto guardado que contenga «{query.trim()}».</p>
        </section>
      ) : (
        <section className="clipboard-list" aria-label="Elementos guardados del portapapeles">
          {filteredItems.map((item, index) => {
            const isCopied = copiedId === item.id;
            return (
              <article key={item.id} className="clipboard-item">
                <div className="clipboard-item-meta">
                  <span className="clipboard-item-index">#{index + 1}</span>
                  <span>{formatTime(item.copiedAt, locale)}</span>
                  <span>·</span>
                  <span>
                    {item.length.toLocaleString(locale)} caracteres
                    {item.lines > 1 ? ` · ${item.lines} líneas` : ""}
                  </span>
                </div>

                <pre className="clipboard-item-text" title={item.text}>
                  {item.text}
                </pre>

                <div className="clipboard-item-actions">
                  <Button
                    variant={isCopied ? "primary" : "secondary"}
                    size="compact"
                    onClick={() => void handleCopy(item.id)}
                  >
                    {isCopied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                    {isCopied ? "¡Copiado!" : "Copiar"}
                  </Button>
                  <button
                    type="button"
                    className="clipboard-remove-btn"
                    aria-label="Eliminar elemento del historial"
                    title="Eliminar del historial"
                    onClick={() => void handleDelete(item.id)}
                  >
                    <IconX size={14} />
                  </button>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
