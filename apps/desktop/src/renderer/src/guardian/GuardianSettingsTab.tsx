import React, { useState } from "react";
import {
  IconClock,
  IconFolder,
  IconFolderPlus,
  IconLock,
  IconServer,
  IconShieldCheck,
  IconTrash,
} from "@tabler/icons-react";

import type {
  GuardianActionMode,
  GuardianDeleteMode,
  GuardianScheduleFrequency,
  GuardianSettings,
  GuardianSettingsPatch,
} from "../../../guardian/guardian-contract.js";
import { Select, SettingRow, SettingsGroup, Switch } from "../shell/page-kit.js";

const ACTION_MODE_OPTIONS: readonly { readonly value: GuardianActionMode; readonly label: string }[] = [
  { value: "ask", label: "Preguntar siempre (recomendado)" },
  { value: "auto-notify", label: "Automático con aviso" },
  { value: "auto", label: "Automático (registra en historial)" },
];

const DELETE_MODE_OPTIONS: readonly { readonly value: GuardianDeleteMode; readonly label: string }[] = [
  { value: "ask", label: "Preguntar siempre (recomendado)" },
  { value: "auto-notify", label: "Automático con aviso (máximo permitido)" },
];

const SCHEDULE_OPTIONS: readonly { readonly value: GuardianScheduleFrequency; readonly label: string }[] = [
  { value: "off", label: "Desactivada (solo manual)" },
  { value: "daily", label: "Diaria" },
  { value: "weekly", label: "Semanal (por defecto)" },
  { value: "monthly", label: "Mensual" },
];

export function GuardianSettingsTab({
  settings,
  localQuarantineDir,
  busy,
  onPatch,
  onPickFolder,
  onTestSmb,
}: {
  readonly settings: GuardianSettings;
  readonly localQuarantineDir: string;
  readonly busy: boolean;
  readonly onPatch: (patch: GuardianSettingsPatch) => Promise<void>;
  readonly onPickFolder: () => Promise<string | null>;
  readonly onTestSmb: (smbPath: string) => Promise<{ readonly ok: boolean; readonly message: string }>;
}) {
  const [smbDraft, setSmbDraft] = useState(settings.smbQuarantinePath);
  const [smbTestResult, setSmbTestResult] = useState<{ readonly ok: boolean; readonly message: string } | null>(null);
  const [testingSmb, setTestingSmb] = useState(false);
  const [keywordDraft, setKeywordDraft] = useState("");

  async function handleTestSmb() {
    setTestingSmb(true);
    setSmbTestResult(null);
    try {
      const result = await onTestSmb(smbDraft);
      setSmbTestResult(result);
    } catch (error) {
      setSmbTestResult({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setTestingSmb(false);
    }
  }

  async function addCustomScanFolder() {
    const picked = await onPickFolder();
    if (!picked) return;
    if (settings.folders.customPaths.includes(picked)) return;
    await onPatch({ folders: { customPaths: [...settings.folders.customPaths, picked] } });
  }

  async function addProtectedFolder() {
    const picked = await onPickFolder();
    if (!picked) return;
    if (settings.protectedPaths.includes(picked)) return;
    await onPatch({ protectedPaths: [...settings.protectedPaths, picked] });
  }

  async function addKeyword() {
    const cleaned = keywordDraft.trim();
    if (!cleaned) return;
    setKeywordDraft("");
    await onPatch({ excludeKeywords: [...settings.excludeKeywords, cleaned] });
  }

  return (
    <div className="cc-stack">
      <SettingsGroup
        title="Seguridad y modo prueba"
        description="El primer escaneo arranca en modo prueba (solo lectura). Desactívalo cuando compruebes que las carpetas y exclusiones están bien."
      >
        <SettingRow
          icon={<IconShieldCheck />}
          label="Modo prueba (solo informar)"
          description="Muestra el informe completo pero bloquea cualquier acción de cuarentena, inicio o borrado."
          control={(
            <Switch
              checked={settings.trialMode}
              label="Modo prueba"
              disabled={busy}
              onChange={(checked) => void onPatch({ trialMode: checked })}
            />
          )}
        />
        <SettingRow
          icon={<IconClock />}
          label="Revisión periódica"
          description="Si encuentra duplicados, archivos sin usar o procesos inusuales, Chibi avisará con la nubecita ⚠."
          control={(
            <Select
              label="Revisión periódica"
              value={settings.schedule}
              disabled={busy}
              options={SCHEDULE_OPTIONS}
              onChange={(value) => void onPatch({ schedule: value })}
            />
          )}
        />
      </SettingsGroup>

      <SettingsGroup
        title="Modos de actuación por acción"
        description="Configura por separado cómo actúa el Guardián. Los duplicados SIEMPRE piden que elijas y confirmes qué copia conservar."
      >
        <SettingRow
          icon={<IconFolder />}
          label="Mover a cuarentena"
          description="En modo automático solo aplica a archivos sin usar; los duplicados siempre preguntan."
          control={(
            <Select
              label="Modo de cuarentena"
              value={settings.actionPolicies.quarantine}
              disabled={busy}
              options={ACTION_MODE_OPTIONS}
              onChange={(value) => void onPatch({ actionPolicies: { quarantine: value } })}
            />
          )}
        />
        <SettingRow
          icon={<IconClock />}
          label="Desactivar programas de inicio"
          description="Desactivación reversible de entradas de usuario en Windows."
          control={(
            <Select
              label="Modo de inicio"
              value={settings.actionPolicies.disableStartup}
              disabled={busy}
              options={ACTION_MODE_OPTIONS}
              onChange={(value) => void onPatch({ actionPolicies: { disableStartup: value } })}
            />
          )}
        />
        <SettingRow
          icon={<IconTrash />}
          label="Vaciar cuarentena caducada (→ Papelera)"
          description={`Envía a la Papelera de Windows los archivos que lleven más de ${settings.quarantineRetentionDays} días en cuarentena.`}
          control={(
            <Select
              label="Modo vaciar cuarentena"
              value={settings.actionPolicies.emptyExpiredQuarantine}
              disabled={busy}
              options={ACTION_MODE_OPTIONS}
              onChange={(value) => void onPatch({ actionPolicies: { emptyExpiredQuarantine: value } })}
            />
          )}
        />
        <SettingRow
          icon={<IconLock />}
          label="Borrado definitivo"
          description="Nunca permite modo Automático silencioso y siempre exige confirmación extra."
          control={(
            <Select
              label="Modo borrado definitivo"
              value={settings.actionPolicies.permanentDelete}
              disabled={busy}
              options={DELETE_MODE_OPTIONS}
              onChange={(value) => void onPatch({ actionPolicies: { permanentDelete: value } })}
            />
          )}
        />
      </SettingsGroup>

      <SettingsGroup
        title="Carpetas a escanear"
        description="Por defecto solo se analizan Descargas y Escritorio. Activa las demás solo cuando quieras incluirlas."
      >
        <SettingRow
          icon={<IconFolder />}
          label="Descargas"
          description="Activada por defecto."
          control={(
            <Switch
              checked={settings.folders.downloads}
              label="Escanear Descargas"
              disabled={busy}
              onChange={(checked) => void onPatch({ folders: { downloads: checked } })}
            />
          )}
        />
        <SettingRow
          icon={<IconFolder />}
          label="Escritorio"
          description="Activada por defecto."
          control={(
            <Switch
              checked={settings.folders.desktop}
              label="Escanear Escritorio"
              disabled={busy}
              onChange={(checked) => void onPatch({ folders: { desktop: checked } })}
            />
          )}
        />
        <SettingRow
          icon={<IconFolder />}
          label="Documentos"
          description="Desactivada por defecto."
          control={(
            <Switch
              checked={settings.folders.documents}
              label="Escanear Documentos"
              disabled={busy}
              onChange={(checked) => void onPatch({ folders: { documents: checked } })}
            />
          )}
        />
        <SettingRow
          icon={<IconFolder />}
          label="Imágenes"
          description="Desactivada por defecto."
          control={(
            <Switch
              checked={settings.folders.pictures}
              label="Escanear Imágenes"
              disabled={busy}
              onChange={(checked) => void onPatch({ folders: { pictures: checked } })}
            />
          )}
        />
        <SettingRow
          icon={<IconFolder />}
          label="Vídeos"
          description="Desactivada por defecto."
          control={(
            <Switch
              checked={settings.folders.videos}
              label="Escanear Vídeos"
              disabled={busy}
              onChange={(checked) => void onPatch({ folders: { videos: checked } })}
            />
          )}
        />
        <div className="guardian-section">
          <div className="guardian-section-header">
            <div>
              <h3>Carpetas personalizadas</h3>
              <p className="guardian-section-sub">Carpetas adicionales que quieras incluir en el análisis.</p>
            </div>
            <button
              type="button"
              className="cc-btn"
              disabled={busy}
              onClick={() => void addCustomScanFolder()}
            >
              <IconFolderPlus size={15} /> Añadir carpeta
            </button>
          </div>
          {settings.folders.customPaths.length === 0 ? (
            <div className="guardian-row-meta">Ninguna carpeta personalizada añadida.</div>
          ) : (
            <div className="guardian-chips">
              {settings.folders.customPaths.map((dir) => (
                <span key={dir} className="guardian-chip">
                  {dir}
                  <button
                    type="button"
                    aria-label={`Quitar ${dir}`}
                    disabled={busy}
                    onClick={() => void onPatch({
                      folders: { customPaths: settings.folders.customPaths.filter((p) => p !== dir) },
                    })}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="Umbrales y cuarentena"
        description={`Cuarentena local por defecto: ${localQuarantineDir}`}
      >
        <SettingRow
          icon={<IconClock />}
          label="Archivos sin usar (meses)"
          description="Usa la fecha más reciente entre modificación y último acceso."
          control={(
            <input
              type="number"
              min={1}
              max={60}
              className="guardian-number-input"
              value={settings.unusedMonths}
              disabled={busy}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isFinite(value) && value >= 1 && value <= 60) {
                  void onPatch({ unusedMonths: value });
                }
              }}
            />
          )}
        />
        <SettingRow
          icon={<IconClock />}
          label="Días en cuarentena"
          description="Días antes de marcar un archivo como listo para pasar a la Papelera de Windows."
          control={(
            <input
              type="number"
              min={1}
              max={365}
              className="guardian-number-input"
              value={settings.quarantineRetentionDays}
              disabled={busy}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isFinite(value) && value >= 1 && value <= 365) {
                  void onPatch({ quarantineRetentionDays: value });
                }
              }}
            />
          )}
        />
        <SettingRow
          icon={<IconFolder />}
          label="Tamaño mínimo de archivos grandes (MB)"
          description="Archivos a partir de este tamaño se muestran en la lista de archivos grandes."
          control={(
            <input
              type="number"
              min={10}
              max={10240}
              className="guardian-number-input"
              value={settings.largeFileMinMb}
              disabled={busy}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isFinite(value) && value >= 10 && value <= 10240) {
                  void onPatch({ largeFileMinMb: value });
                }
              }}
            />
          )}
        />
        <div className="guardian-section">
          <div className="guardian-section-header">
            <div>
              <h3><IconServer size={15} /> Carpeta compartida SMB del servidor (opcional)</h3>
              <p className="guardian-section-sub">
                Cuando crees tu recurso en Strata (p. ej. <code>\\192.168.1.50\cuarentena</code>), escríbelo aquí. Si no está accesible, se usará automáticamente la cuarentena local.
              </p>
            </div>
          </div>
          <div className="guardian-input-row">
            <input
              type="text"
              className="guardian-text-input"
              placeholder="\\192.168.1.50\cuarentena"
              value={smbDraft}
              disabled={busy || testingSmb}
              onChange={(e) => {
                setSmbDraft(e.target.value);
                setSmbTestResult(null);
              }}
            />
            <button
              type="button"
              className="cc-btn"
              disabled={busy || testingSmb || !smbDraft.trim()}
              onClick={() => void handleTestSmb()}
            >
              {testingSmb ? "Probando…" : "Probar conexión SMB"}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-primary"
              disabled={busy || testingSmb}
              onClick={() => void onPatch({ smbQuarantinePath: smbDraft })}
            >
              Guardar ruta SMB
            </button>
          </div>
          {smbTestResult && (
            <div className={`guardian-row-meta ${smbTestResult.ok ? "" : ""}`} role="status">
              <span className={`guardian-badge ${smbTestResult.ok ? "is-good" : "is-danger"}`}>
                {smbTestResult.ok ? "SMB OK" : "Error SMB"}
              </span>{" "}
              {smbTestResult.message}
            </div>
          )}
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="Exclusiones y carpetas protegidas"
        description="Windows, Program Files, ProgramData, AppData y carpetas de código (.git, node_modules, dev-chibi, package.json…) siempre están excluidas automáticamente."
      >
        <div className="guardian-section">
          <div className="guardian-section-header">
            <div>
              <h3>Carpetas protegidas</h3>
              <p className="guardian-section-sub">Nunca se escanearán ni podrán enviarse a cuarentena.</p>
            </div>
            <button
              type="button"
              className="cc-btn"
              disabled={busy}
              onClick={() => void addProtectedFolder()}
            >
              <IconLock size={15} /> Proteger carpeta
            </button>
          </div>
          {settings.protectedPaths.length === 0 ? (
            <div className="guardian-row-meta">No has añadido carpetas protegidas extra todavía.</div>
          ) : (
            <div className="guardian-chips">
              {settings.protectedPaths.map((dir) => (
                <span key={dir} className="guardian-chip">
                  {dir}
                  <button
                    type="button"
                    aria-label={`Quitar protección de ${dir}`}
                    disabled={busy}
                    onClick={() => void onPatch({
                      protectedPaths: settings.protectedPaths.filter((p) => p !== dir),
                    })}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="guardian-section">
          <div className="guardian-section-header">
            <div>
              <h3>Palabras clave de exclusión (palabra completa)</h3>
              <p className="guardian-section-sub">
                Solo coinciden con palabras completas (p. ej. &quot;uni&quot; excluye &quot;Uni&quot; o &quot;mi-uni&quot;, pero NO &quot;Unity&quot; ni &quot;community&quot;).
              </p>
            </div>
          </div>
          <div className="guardian-input-row">
            <input
              type="text"
              className="guardian-text-input"
              placeholder="Añadir palabra clave (ej. matematicas)"
              value={keywordDraft}
              disabled={busy}
              onChange={(e) => setKeywordDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void addKeyword();
                }
              }}
            />
            <button
              type="button"
              className="cc-btn"
              disabled={busy || !keywordDraft.trim()}
              onClick={() => void addKeyword()}
            >
              Añadir
            </button>
          </div>
          <div className="guardian-chips">
            {settings.excludeKeywords.map((kw) => (
              <span key={kw} className="guardian-chip">
                {kw}
                <button
                  type="button"
                  aria-label={`Quitar palabra clave ${kw}`}
                  disabled={busy}
                  onClick={() => void onPatch({
                    excludeKeywords: settings.excludeKeywords.filter((item) => item !== kw),
                  })}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      </SettingsGroup>
    </div>
  );
}
