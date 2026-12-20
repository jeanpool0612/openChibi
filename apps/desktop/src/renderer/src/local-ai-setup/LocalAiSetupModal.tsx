import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconCpu,
  IconDownload,
  IconMicrophone,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlugConnected,
  IconRefresh,
  IconServer,
  IconShieldLock,
  IconSparkles,
  IconWorld,
  IconX,
} from "@tabler/icons-react";

import logoUrl from "../../../../assets/openpets-logo.webp";
import type { ControlCenterApi } from "../../../ipc/control-center-ipc-contract.js";
import {
  checkDiskSpaceForDownload,
  type DetectedLocalService,
  type LocalAiSetupProbeResult,
  type LocalAiSetupProgress,
  type RecommendedModelOption,
} from "../../../local-ai-setup/local-ai-setup-contract.js";
import {
  checkDiskSpaceForWhisper,
  estimateWhisperInstallMb,
  LOCAL_WHISPER_MODELS,
  type LocalWhisperBackend,
  type LocalWhisperModelId,
  type LocalWhisperProbeResult,
  type LocalWhisperProgress,
} from "../../../voice/local-whisper-contract.js";
import { Button } from "../components/ui/Button.js";
import "./local-ai-setup.css";

type WizardStep = "detect" | "choose" | "install" | "result" | "voice";
type ChooseMode = "local" | "server";

export type LocalAiSetupModalApi = Pick<
  ControlCenterApi,
  | "probeLocalAiSetup"
  | "testLocalAiServer"
  | "connectLocalAiProvider"
  | "startLocalAiInstall"
  | "pauseLocalAiInstall"
  | "cancelLocalAiInstall"
  | "dismissLocalAiSetup"
  | "onLocalAiSetupProgress"
  | "probeLocalWhisper"
  | "installLocalWhisper"
  | "cancelLocalWhisper"
  | "onLocalWhisperProgress"
>;

function formatBytesGb(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${Math.round(bytes / (1024 ** 2))} MB`;
}

export function LocalAiSetupModal({
  api,
  open,
  onClose,
  onCompleted,
}: {
  readonly api: LocalAiSetupModalApi;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCompleted?: () => void;
}) {
  const [step, setStep] = useState<WizardStep>("detect");
  const [probe, setProbe] = useState<LocalAiSetupProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [chooseMode, setChooseMode] = useState<ChooseMode>("local");
  const [selectedModelId, setSelectedModelId] = useState<string>("");
  const [detectedModelChoice, setDetectedModelChoice] = useState<Record<string, string>>({});

  // Custom server form state
  const [serverUrl, setServerUrl] = useState("");
  const [serverKey, setServerKey] = useState("");
  const [serverModel, setServerModel] = useState("");
  const [serverModels, setServerModels] = useState<readonly string[]>([]);
  const [serverTesting, setServerTesting] = useState(false);
  const [serverError, setServerError] = useState("");
  const [connecting, setConnecting] = useState(false);

  // Install / download progress state
  const [progress, setProgress] = useState<LocalAiSetupProgress>({
    phase: "idle",
    percent: null,
    message: "",
  });
  const [lastInstallOption, setLastInstallOption] = useState<RecommendedModelOption | null>(null);

  // Optional local voice (whisper.cpp) step state
  const [whisperProbe, setWhisperProbe] = useState<LocalWhisperProbeResult | null>(null);
  const [whisperProbing, setWhisperProbing] = useState(false);
  const [whisperModelId, setWhisperModelId] = useState<LocalWhisperModelId>("small-q5_1");
  const [whisperBackend, setWhisperBackend] = useState<LocalWhisperBackend>("cpu");
  const [whisperProgress, setWhisperProgress] = useState<LocalWhisperProgress>({
    phase: "idle",
    percent: null,
    message: "",
  });

  const runWhisperProbe = useCallback(async () => {
    setWhisperProbing(true);
    try {
      const next = await api.probeLocalWhisper();
      setWhisperProbe(next);
      setWhisperModelId(next.installedModelId ?? "small-q5_1");
      setWhisperBackend(next.installedBackend ?? next.recommendedBackend);
    } catch (error) {
      void error;
    } finally {
      setWhisperProbing(false);
    }
  }, [api]);

  const runProbe = useCallback(async () => {
    setProbing(true);
    try {
      const result = await api.probeLocalAiSetup();
      setProbe(result);
      setSelectedModelId(result.recommendation.recommendedModelId);
      const defaults: Record<string, string> = {};
      for (const svc of result.detectedServices) {
        if (svc.models[0]) defaults[svc.engine] = svc.models[0];
      }
      setDetectedModelChoice(defaults);
    } finally {
      setProbing(false);
    }
  }, [api]);

  useEffect(() => {
    if (!open) return;
    setStep("detect");
    setChooseMode("local");
    setServerError("");
    setProgress({ phase: "idle", percent: null, message: "" });
    setWhisperProgress({ phase: "idle", percent: null, message: "" });
    void runProbe();
  }, [open, runProbe]);

  useEffect(() => {
    if (!open || step !== "voice") return;
    void runWhisperProbe();
  }, [open, step, runWhisperProbe]);

  useEffect(() => {
    if (!open) return;
    const unsubAi = api.onLocalAiSetupProgress((next) => {
      setProgress(next);
      if (next.phase === "done" || next.phase === "error") {
        setStep("result");
      }
    });
    const unsubWhisper = api.onLocalWhisperProgress((next) => {
      setWhisperProgress(next);
      if (next.phase === "done") {
        void runWhisperProbe();
        onCompleted?.();
      }
    });
    return () => {
      unsubAi();
      unsubWhisper();
    };
  }, [api, open, runWhisperProbe, onCompleted]);

  const selectedOption = useMemo<RecommendedModelOption | null>(() => {
    if (!probe) return null;
    return probe.recommendation.options.find((opt) => opt.id === selectedModelId)
      ?? probe.recommendation.options[0]
      ?? null;
  }, [probe, selectedModelId]);

  const diskCheck = useMemo(() => {
    if (!probe || !selectedOption) return null;
    return checkDiskSpaceForDownload(probe.hardware.freeDiskGb, selectedOption.sizeGb);
  }, [probe, selectedOption]);

  const whisperExpectedMb = useMemo(() => {
    const reuseBinary = Boolean(whisperProbe?.binaryInstalled && whisperProbe.installedBackend === whisperBackend);
    return estimateWhisperInstallMb(whisperModelId, whisperBackend, reuseBinary);
  }, [whisperProbe, whisperModelId, whisperBackend]);

  const whisperDiskCheck = useMemo(() => {
    if (!whisperProbe) return null;
    return checkDiskSpaceForWhisper(whisperProbe.freeDiskGb, whisperExpectedMb);
  }, [whisperProbe, whisperExpectedMb]);

  if (!open) return null;

  async function handleConnectDetected(service: DetectedLocalService): Promise<void> {
    const model = detectedModelChoice[service.engine] || service.models[0] || "";
    if (!model) {
      setChooseMode("server");
      setServerUrl(service.baseUrl);
      setStep("choose");
      return;
    }
    setConnecting(true);
    try {
      await api.connectLocalAiProvider({
        label: service.label,
        baseUrl: service.baseUrl,
        model,
        engine: service.engine,
      });
      setProgress({
        phase: "done",
        modelLabel: `${service.label} · ${model}`,
        percent: 100,
        message: `¡Listo! Chibi ya está conectado a ${service.label} (${model}).`,
      });
      setStep("result");
      onCompleted?.();
    } catch (err) {
      setProgress({
        phase: "error",
        percent: null,
        message: "No se pudo guardar el proveedor detectado.",
        error: err instanceof Error ? err.message : String(err),
      });
      setStep("result");
    } finally {
      setConnecting(false);
    }
  }

  function selectTailscaleEndpoint(url: string, model?: string): void {
    setServerUrl(url);
    setServerModel(model ?? "");
    setServerModels(model ? [model] : []);
    setServerError("");
    setChooseMode("server");
    setStep("choose");
  }

  async function handleTestServer(): Promise<void> {
    setServerTesting(true);
    setServerError("");
    try {
      const result = await api.testLocalAiServer(serverUrl, serverKey || undefined);
      if (!result.ok) {
        setServerModels([]);
        setServerError(result.error || "No se pudo conectar al servidor.");
        return;
      }
      setServerModels(result.models);
      if (result.models[0] && !serverModel) {
        setServerModel(result.models[0]);
      }
    } finally {
      setServerTesting(false);
    }
  }

  async function handleConnectServer(): Promise<void> {
    const chosenModel = serverModel.trim() || serverModels[0] || "";
    if (!serverUrl.trim() || !chosenModel) {
      setServerError("Introduce la URL del servidor y el nombre del modelo.");
      return;
    }
    setConnecting(true);
    setServerError("");
    try {
      await api.connectLocalAiProvider({
        label: "Servidor IA local",
        baseUrl: serverUrl.trim(),
        model: chosenModel,
        ...(serverKey.trim() ? { apiKey: serverKey.trim() } : {}),
        engine: "custom",
      });
      setProgress({
        phase: "done",
        modelLabel: chosenModel,
        percent: 100,
        message: `¡Listo! Chibi ya está conectado a tu servidor (${chosenModel}).`,
      });
      setStep("result");
      onCompleted?.();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnecting(false);
    }
  }

  async function handleStartInstall(option: RecommendedModelOption): Promise<void> {
    setLastInstallOption(option);
    setStep("install");
    setProgress({
      phase: "checking-space",
      engine: option.engine,
      modelLabel: option.label,
      percent: null,
      message: "Preparando instalación…",
    });
    const finalProgress = await api.startLocalAiInstall({
      engine: option.engine,
      modelTag: option.modelTag,
      ...(option.strataModel ? { strataModel: option.strataModel } : {}),
      expectedSizeGb: option.sizeGb,
    });
    setProgress(finalProgress);
    if (finalProgress.phase === "done") {
      setStep("result");
      onCompleted?.();
    } else if (finalProgress.phase === "error") {
      setStep("result");
    }
  }

  async function handleSkipNow(failedReason?: string): Promise<void> {
    await api.dismissLocalAiSetup(failedReason);
    onClose();
  }

  async function handleStartWhisperInstall(): Promise<void> {
    setWhisperProgress({
      phase: "checking-space",
      percent: 2,
      message: "Preparando instalación de voz local…",
      modelId: whisperModelId,
      backend: whisperBackend,
    });
    const finalProgress = await api.installLocalWhisper({
      modelId: whisperModelId,
      backend: whisperBackend,
    });
    setWhisperProgress(finalProgress);
    if (finalProgress.phase === "done") {
      await runWhisperProbe();
      onCompleted?.();
    }
  }

  const isInstalling = progress.phase === "checking-space"
    || progress.phase === "installing-engine"
    || progress.phase === "starting-engine"
    || progress.phase === "downloading-model"
    || progress.phase === "configuring";

  const isInstallingWhisper = whisperProgress.phase === "checking-space"
    || whisperProgress.phase === "downloading-binary"
    || whisperProgress.phase === "extracting-binary"
    || whisperProgress.phase === "downloading-model"
    || whisperProgress.phase === "starting-server"
    || whisperProgress.phase === "configuring";

  const stepIndex = step === "detect" ? 0 : step === "choose" ? 1 : step === "install" ? 2 : step === "result" ? 3 : 4;

  return (
    <div className="local-ai-backdrop" role="dialog" aria-modal="true" aria-label="Asistente de IA local">
      <div className="local-ai-modal">
        <header className="local-ai-header">
          <div className="local-ai-brand">
            <img src={logoUrl} alt="Chibi Desk" />
            <div>
              <h2>Configura la IA local de Chibi</h2>
              <p>Todo corre en tu PC o servidor local. Nada se instala sin tu confirmación.</p>
            </div>
          </div>
          {!isInstalling && !isInstallingWhisper && (
            <button
              type="button"
              className="cc-icon-button"
              aria-label="Cerrar asistente"
              onClick={() => void handleSkipNow(progress.phase === "error" ? progress.error : undefined)}
            >
              <IconX size={16} />
            </button>
          )}
        </header>

        <div className="local-ai-steps" aria-hidden="true">
          <span className={`local-ai-step-pill ${stepIndex === 0 ? "active" : stepIndex > 0 ? "done" : ""}`}>1. Detección</span>
          <span className={`local-ai-step-pill ${stepIndex === 1 ? "active" : stepIndex > 1 ? "done" : ""}`}>2. Elegir IA</span>
          <span className={`local-ai-step-pill ${stepIndex === 2 ? "active" : stepIndex > 2 ? "done" : ""}`}>3. Instalación</span>
          <span className={`local-ai-step-pill ${stepIndex === 3 ? "active" : stepIndex > 3 ? "done" : ""}`}>4. Listo</span>
          <span className={`local-ai-step-pill ${stepIndex === 4 ? "active" : ""}`}>5. Voz (opcional)</span>
        </div>

        <div className="local-ai-body">
          {step === "detect" && (
            <>
              {probing || !probe ? (
                <div className="local-ai-card">
                  <div className="local-ai-card-title">
                    <IconSparkles size={16} />
                    Analizando tu equipo y buscando IA local activa…
                  </div>
                  <div className="local-ai-progress-track">
                    <div className="local-ai-progress-fill indeterminate" />
                  </div>
                  <p className="local-ai-model-desc">
                    Comprobando Strata (:8080/health), Ollama (:11434), LM Studio (:1234), GPU, RAM y espacio libre.
                  </p>
                </div>
              ) : (
                <>
                  {probe.detectedServices.length > 0 && (
                    <div className="local-ai-card highlight">
                      <div className="local-ai-card-head">
                        <span className="local-ai-card-title">
                          <IconPlugConnected size={16} />
                          IA local detectada en este equipo
                        </span>
                        <span className="local-ai-badge ok">Lista para usar</span>
                      </div>
                      {probe.detectedServices.map((svc) => (
                        <div key={svc.engine} className="local-ai-model-option">
                          <div className="local-ai-model-copy">
                            <div className="local-ai-model-title">{svc.label}</div>
                            <div className="local-ai-model-desc">
                              {svc.models.length > 0
                                ? `${svc.models.length} modelo(s) disponible(s)`
                                : "Servicio activo, sin modelos descargados todavía."}
                            </div>
                            {svc.models.length > 1 && (
                              <select
                                className="local-ai-input"
                                value={detectedModelChoice[svc.engine] ?? svc.models[0]}
                                onChange={(e) => setDetectedModelChoice((prev) => ({ ...prev, [svc.engine]: e.target.value }))}
                              >
                                {svc.models.map((m) => (
                                  <option key={m} value={m}>{m}</option>
                                ))}
                              </select>
                            )}
                          </div>
                          <Button
                            variant="primary"
                            size="compact"
                            disabled={connecting}
                            onClick={() => void handleConnectDetected(svc)}
                          >
                            {svc.models.length > 0 ? "Conectar directamente" : "Configurar"}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}

                  {probe.tailscale?.installed && (
                    <div className={`local-ai-card ${probe.tailscale.connected ? "highlight" : ""}`}>
                      <div className="local-ai-card-head">
                        <span className="local-ai-card-title">
                          <IconWorld size={16} />
                          Tailscale (acceso fuera de casa)
                        </span>
                        <span className={`local-ai-badge ${probe.tailscale.connected ? "ok" : "subtle"}`}>
                          {probe.tailscale.connected ? "Conectado" : "Desconectado"}
                        </span>
                      </div>
                      {probe.tailscale.connected ? (
                        <>
                          <p className="local-ai-model-desc" style={{ margin: 0 }}>
                            Usa la dirección <code>100.x.x.x</code> de tu servidor en Tailscale para que Chibi siga funcionando aunque salgas de casa.
                            {probe.tailscale.selfIp ? ` Tu IP actual: ${probe.tailscale.selfIp}.` : ""}
                          </p>
                          {probe.tailscale.peers.filter((peer) => peer.online).slice(0, 4).map((peer) => (
                            <div key={peer.ip} className="local-ai-model-option">
                              <div className="local-ai-model-copy">
                                <div className="local-ai-model-title">
                                  <span>{peer.hostName}</span>
                                  <span className="local-ai-badge subtle">{peer.ip}</span>
                                  {peer.detectedServices.length > 0 && (
                                    <span className="local-ai-badge ok">IA detectada</span>
                                  )}
                                </div>
                                <div className="local-ai-model-desc">
                                  {peer.detectedServices.length > 0
                                    ? peer.detectedServices.map((svc) => svc.label).join(" · ")
                                    : `Disponible en tu red Tailscale (${peer.ip})`}
                                </div>
                              </div>
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                <Button
                                  variant="primary"
                                  size="compact"
                                  onClick={() => selectTailscaleEndpoint(
                                    peer.detectedServices[0]?.baseUrl ?? `http://${peer.ip}:8080/v1`,
                                    peer.detectedServices[0]?.models[0],
                                  )}
                                >
                                  Usar {peer.ip}
                                </Button>
                              </div>
                            </div>
                          ))}
                        </>
                      ) : (
                        <p className="local-ai-model-desc" style={{ margin: 0 }}>
                          Tailscale está instalado pero inactivo. Conéctalo si quieres usar tu servidor <code>100.x.x.x</code> fuera de casa.
                        </p>
                      )}
                    </div>
                  )}

                  <div className="local-ai-hw-grid">
                    <div className="local-ai-hw-card">
                      <span className="local-ai-hw-label">GPU / VRAM</span>
                      <span className="local-ai-hw-value" title={probe.hardware.gpuName}>
                        {probe.hardware.gpuName}
                      </span>
                      <span className="local-ai-hw-sub">
                        {probe.hardware.vramGb ? `${probe.hardware.vramGb} GB VRAM` : "VRAM compartida"}
                      </span>
                    </div>
                    <div className="local-ai-hw-card">
                      <span className="local-ai-hw-label">Memoria RAM</span>
                      <span className="local-ai-hw-value">{probe.hardware.ramGb} GB</span>
                      <span className="local-ai-hw-sub">
                        {probe.hardware.ramGb >= 24 ? "Apta para Strata" : probe.hardware.ramGb >= 12 ? "Portátil estándar" : "Portátil ligero"}
                      </span>
                    </div>
                    <div className="local-ai-hw-card">
                      <span className="local-ai-hw-label">Espacio libre ({probe.hardware.targetDrive})</span>
                      <span className="local-ai-hw-value">{probe.hardware.freeDiskGb} GB</span>
                      <span className="local-ai-hw-sub">Comprobado para descargas</span>
                    </div>
                  </div>

                  <div className="local-ai-card">
                    <div className="local-ai-card-head">
                      <span className="local-ai-card-title">
                        <IconCpu size={16} />
                        Recomendación para tu equipo
                      </span>
                      <span className="local-ai-badge">
                        {probe.recommendation.recommendedEngine === "strata" ? "Strata" : "Ollama"}
                      </span>
                    </div>
                    <p className="local-ai-model-desc" style={{ margin: 0 }}>
                      {probe.recommendation.reason}
                    </p>
                  </div>
                </>
              )}
            </>
          )}

          {step === "choose" && probe && (
            <>
              <div className="local-ai-inline-row">
                <Button
                  variant={chooseMode === "local" ? "primary" : "secondary"}
                  size="compact"
                  onClick={() => setChooseMode("local")}
                >
                  <IconDownload size={14} />
                  Instalar IA local en este PC
                </Button>
                <Button
                  variant={chooseMode === "server" ? "primary" : "secondary"}
                  size="compact"
                  onClick={() => setChooseMode("server")}
                >
                  <IconServer size={14} />
                  Conectar a un servidor
                </Button>
              </div>

              {chooseMode === "local" ? (
                <>
                  <div className="local-ai-model-list">
                    {probe.recommendation.options.map((option) => {
                      const isRec = option.id === probe.recommendation.recommendedModelId;
                      const isSel = option.id === selectedOption?.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          className={`local-ai-model-option ${isSel ? "selected" : ""}`}
                          onClick={() => setSelectedModelId(option.id)}
                        >
                          <div className="local-ai-model-copy">
                            <div className="local-ai-model-title">
                              <span>{option.label}</span>
                              {isRec && <span className="local-ai-badge">Recomendado</span>}
                              {option.badge && !isRec && <span className="local-ai-badge subtle">{option.badge}</span>}
                            </div>
                            <div className="local-ai-model-desc">{option.description}</div>
                            <div className="local-ai-model-desc">
                              Velocidad estimada: <strong>{option.estimatedSpeed}</strong>
                            </div>
                          </div>
                          <div className="local-ai-model-meta">
                            <span className="local-ai-model-size">~{option.sizeGb} GB</span>
                            <span>{option.engine === "strata" ? "Strata" : "Ollama"}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {selectedOption && diskCheck && (
                    <div className={`local-ai-notice ${diskCheck.ok ? "ok" : "error"}`}>
                      {diskCheck.ok
                        ? `Espacio suficiente en ${probe.hardware.targetDrive}: tienes ${probe.hardware.freeDiskGb} GB libres (descarga prevista ~${selectedOption.sizeGb} GB, recomendado ${diskCheck.requiredWithMarginGb} GB con margen).`
                        : `Falta espacio en ${probe.hardware.targetDrive}: necesitas ~${diskCheck.requiredWithMarginGb} GB libres y solo hay ${probe.hardware.freeDiskGb} GB (faltan ${diskCheck.missingGb} GB). Elige un modelo más ligero o libera espacio.`}
                    </div>
                  )}

                  {selectedOption?.engine === "strata" && (
                    <div className="local-ai-notice warn">
                      Strata se instalará con <code>winget install --id Niko1221.Strata</code> (comprobaremos <code>strata --version</code> tras instalar) y arrancará con <code>strata launch --family inkling-2-mini --model {selectedOption.strataModel} --save-preset Chibi</code>.
                    </div>
                  )}
                </>
              ) : (
                <div className="local-ai-card">
                  {probe.tailscale?.installed && probe.tailscale.connected && (
                    <div className="local-ai-notice ok" style={{ marginBottom: 10 }}>
                      <div style={{ fontWeight: 600, marginBottom: 4 }}>
                        Tailscale detectado: conecta con tu servidor <code>100.x.x.x</code> para usarlo también fuera de casa
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {probe.tailscale.peers.filter((peer) => peer.online).slice(0, 4).map((peer) => (
                          <Button
                            key={peer.ip}
                            variant="secondary"
                            size="compact"
                            onClick={() => selectTailscaleEndpoint(
                              peer.detectedServices[0]?.baseUrl ?? `http://${peer.ip}:8080/v1`,
                              peer.detectedServices[0]?.models[0],
                            )}
                          >
                            {peer.hostName} ({peer.ip}:8080)
                          </Button>
                        ))}
                        {probe.tailscale.peers.filter((peer) => peer.online).length === 0 && probe.tailscale.selfIp && (
                          <Button
                            variant="secondary"
                            size="compact"
                            onClick={() => selectTailscaleEndpoint(`http://${probe.tailscale!.selfIp}:8080/v1`)}
                          >
                            Usar {probe.tailscale.selfIp}:8080
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                  <div className="local-ai-form-row">
                    <label htmlFor="local-ai-server-url">URL base del servidor (compatible OpenAI)</label>
                    <div className="local-ai-inline-row">
                      <input
                        id="local-ai-server-url"
                        className="local-ai-input"
                        value={serverUrl}
                        placeholder="http://192.168.1.50:8080/v1"
                        onChange={(e) => setServerUrl(e.target.value)}
                      />
                      <Button
                        variant="secondary"
                        size="compact"
                        disabled={serverTesting}
                        onClick={() => void handleTestServer()}
                      >
                        {serverTesting ? "Probando…" : "Probar"}
                      </Button>
                    </div>
                  </div>
                  <div className="local-ai-form-row">
                    <label htmlFor="local-ai-server-key">API key (opcional)</label>
                    <input
                      id="local-ai-server-key"
                      type="password"
                      className="local-ai-input"
                      value={serverKey}
                      placeholder="Déjalo vacío si tu servidor local no requiere clave"
                      onChange={(e) => setServerKey(e.target.value)}
                    />
                  </div>
                  <div className="local-ai-form-row">
                    <label htmlFor="local-ai-server-model">Modelo</label>
                    {serverModels.length > 0 ? (
                      <select
                        id="local-ai-server-model"
                        className="local-ai-input"
                        value={serverModel || serverModels[0]}
                        onChange={(e) => setServerModel(e.target.value)}
                      >
                        {serverModels.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="local-ai-server-model"
                        className="local-ai-input"
                        value={serverModel}
                        placeholder="Ej. inkling-2-mini-sq-15 o ministral-3:3b"
                        onChange={(e) => setServerModel(e.target.value)}
                      />
                    )}
                  </div>
                  {serverError && <div className="local-ai-notice error">{serverError}</div>}
                </div>
              )}
            </>
          )}

          {step === "install" && (
            <div className="local-ai-card">
              <div className="local-ai-card-head">
                <span className="local-ai-card-title">
                  <IconDownload size={16} />
                  {progress.modelLabel || lastInstallOption?.label || "Instalando IA local"}
                </span>
                <span className="local-ai-badge subtle">
                  {progress.phase === "paused" ? "En pausa" : progress.percent !== null ? `${progress.percent}%` : "En curso…"}
                </span>
              </div>

              <div className="local-ai-progress-track">
                <div
                  className={`local-ai-progress-fill ${progress.percent === null && isInstalling ? "indeterminate" : ""}`}
                  style={progress.percent !== null ? { width: `${progress.percent}%` } : undefined}
                />
              </div>

              <div className="local-ai-progress-meta">
                <span>{progress.message}</span>
                <span>
                  {progress.downloadedBytes && progress.totalBytes
                    ? `${formatBytesGb(progress.downloadedBytes)} / ${formatBytesGb(progress.totalBytes)}`
                    : lastInstallOption
                      ? `Tamaño previsto: ~${lastInstallOption.sizeGb} GB`
                      : ""}
                </span>
              </div>

              {progress.detail && <div className="local-ai-detail-line">{progress.detail}</div>}
              {progress.strataVersionWarning && (
                <div className="local-ai-notice warn">{progress.strataVersionWarning}</div>
              )}
            </div>
          )}

          {step === "result" && (
            <div className="local-ai-card">
              {progress.phase === "done" ? (
                <>
                  <div className="local-ai-card-title" style={{ color: "var(--cc-ok)" }}>
                    <IconCheck size={18} />
                    ¡IA local configurada correctamente!
                  </div>
                  <div className="local-ai-notice ok">{progress.message}</div>
                  {progress.strataVersionWarning && (
                    <div className="local-ai-notice warn">{progress.strataVersionWarning}</div>
                  )}
                  {progress.nextLaunchHint && (
                    <div className="local-ai-detail-line">{progress.nextLaunchHint}</div>
                  )}
                </>
              ) : (
                <>
                  <div className="local-ai-card-title" style={{ color: "var(--cc-danger)" }}>
                    <IconAlertTriangle size={18} />
                    No se pudo completar la configuración de IA
                  </div>
                  <div className="local-ai-notice error">
                    {progress.error || progress.message}
                  </div>
                  <p className="local-ai-model-desc" style={{ margin: 0 }}>
                    Chibi Desk seguirá funcionando con normalidad sin IA (Panel, Guardián del PC, plugins y animaciones). Chibi mostrará su nubecita ✕ con el aviso, y podrás repetir este asistente en cualquier momento desde <strong>Configuración</strong>.
                  </p>
                </>
              )}
            </div>
          )}
          {step === "voice" && (
            <div className="local-ai-card">
              <div className="local-ai-card-head">
                <span className="local-ai-card-title">
                  <IconMicrophone size={16} />
                  ¿Quieres hablarle a Chibi por voz?
                </span>
                <span className="local-ai-badge subtle">Opcional · 100 % local</span>
              </div>
              <p className="local-ai-model-desc" style={{ margin: 0 }}>
                Instala el reconocimiento de voz local con <strong>whisper.cpp</strong> (sin nube ni Python). Podrás pulsar el micrófono o tu atajo global para dictarle mensajes o comandos a Chibi; por defecto responde en texto y revisas el texto antes de enviarlo.
              </p>

              {whisperProbing && !whisperProbe ? (
                <div className="local-ai-progress-track">
                  <div className="local-ai-progress-fill indeterminate" />
                </div>
              ) : whisperProbe && (
                <>
                  <div className="local-ai-hw-grid" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
                    <div className="local-ai-hw-card">
                      <span className="local-ai-hw-label">Aceleración detectada</span>
                      <span className="local-ai-hw-value">
                        {whisperProbe.hasNvidiaGpu ? `GPU NVIDIA (${whisperProbe.gpuName})` : "CPU"}
                      </span>
                    </div>
                    <div className="local-ai-hw-card">
                      <span className="local-ai-hw-label">Espacio libre ({whisperProbe.targetDrive})</span>
                      <span className="local-ai-hw-value">{whisperProbe.freeDiskGb} GB</span>
                    </div>
                  </div>

                  {whisperProbe.installed && whisperProgress.phase !== "done" && (
                    <div className="local-ai-notice ok">
                      Ya tienes Whisper local instalado ({whisperProbe.installedModelId}). Puedes conservarlo o cambiar de modelo abajo.
                    </div>
                  )}

                  {!isInstallingWhisper && whisperProgress.phase !== "done" && (
                    <>
                      {LOCAL_WHISPER_MODELS.map((model) => {
                        const selected = whisperModelId === model.id;
                        return (
                          <label
                            key={model.id}
                            className={`local-ai-model-option ${selected ? "selected" : ""}`}
                            style={{ cursor: "pointer", justifyContent: "flex-start", alignItems: "flex-start", gap: 12 }}
                          >
                            <input
                              type="radio"
                              name="local-whisper-model"
                              checked={selected}
                              style={{ marginTop: 3 }}
                              onChange={() => setWhisperModelId(model.id)}
                            />
                            <div className="local-ai-model-copy" style={{ flex: 1 }}>
                              <div className="local-ai-model-title">
                                {model.label}
                                <span className="local-ai-badge subtle">~{model.modelSizeMb} MB</span>
                              </div>
                              <div className="local-ai-model-desc">{model.description}</div>
                            </div>
                          </label>
                        );
                      })}

                      {whisperProbe.hasNvidiaGpu && (
                        <div className="local-ai-form-row">
                          <label htmlFor="wizard-whisper-backend">Motor de ejecución</label>
                          <select
                            id="wizard-whisper-backend"
                            className="local-ai-input"
                            value={whisperBackend}
                            onChange={(e) => setWhisperBackend(e.target.value as LocalWhisperBackend)}
                          >
                            <option value="cuda">GPU NVIDIA (CUDA · más rápido, motor ~360 MB)</option>
                            <option value="cpu">Solo CPU (descarga mínima, motor ~25 MB)</option>
                          </select>
                        </div>
                      )}

                      {whisperDiskCheck && !whisperDiskCheck.ok && (
                        <div className="local-ai-notice error">
                          Espacio insuficiente en {whisperProbe.targetDrive}: hacen falta ~{whisperDiskCheck.requiredMb} MB libres y quedan {whisperDiskCheck.freeDiskMb} MB.
                        </div>
                      )}
                    </>
                  )}

                  {isInstallingWhisper && (
                    <>
                      <div className="local-ai-progress-track">
                        <div
                          className={`local-ai-progress-fill ${whisperProgress.percent === null ? "indeterminate" : ""}`}
                          style={whisperProgress.percent !== null ? { width: `${whisperProgress.percent}%` } : undefined}
                        />
                      </div>
                      <div className="local-ai-progress-meta">
                        <span>{whisperProgress.message}</span>
                        <span>
                          {whisperProgress.downloadedBytes && whisperProgress.totalBytes
                            ? `${formatBytesGb(whisperProgress.downloadedBytes)} / ${formatBytesGb(whisperProgress.totalBytes)}`
                            : whisperProgress.percent !== null
                              ? `${whisperProgress.percent}%`
                              : `~${whisperExpectedMb} MB`}
                        </span>
                      </div>
                    </>
                  )}

                  {whisperProgress.phase === "done" && (
                    <div className="local-ai-notice ok">
                      <IconCheck size={15} style={{ verticalAlign: "middle", marginRight: 6 }} />
                      {whisperProgress.message}
                    </div>
                  )}

                  {whisperProgress.phase === "error" && (
                    <div className="local-ai-notice error">
                      {whisperProgress.error || whisperProgress.message}
                    </div>
                  )}

                  <div className="local-ai-detail-line">
                    <IconShieldLock size={13} style={{ verticalAlign: "middle", marginRight: 5 }} />
                    El audio se procesa en local (127.0.0.1) y nunca se guarda en disco.
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <footer className="local-ai-footer">
          <div>
            {step === "detect" && (
              <div style={{ display: "flex", gap: 8 }}>
                <Button variant="secondary" size="compact" icon={<IconRefresh size={14} />} disabled={probing} onClick={() => void runProbe()}>
                  Volver a detectar
                </Button>
                <Button variant="secondary" size="compact" icon={<IconMicrophone size={14} />} onClick={() => setStep("voice")}>
                  Solo configurar voz
                </Button>
              </div>
            )}
            {step === "choose" && (
              <Button variant="secondary" size="compact" onClick={() => setStep("detect")}>
                Atrás
              </Button>
            )}
            {step === "install" && (
              <Button
                variant="secondary"
                size="compact"
                onClick={async () => {
                  await api.cancelLocalAiInstall();
                  setStep("choose");
                }}
              >
                Cancelar
              </Button>
            )}
            {step === "voice" && isInstallingWhisper && (
              <Button
                variant="secondary"
                size="compact"
                onClick={() => void api.cancelLocalWhisper()}
              >
                Cancelar descarga
              </Button>
            )}
          </div>

          <div className="local-ai-footer-right">
            {(step === "detect" || step === "choose") && (
              <Button variant="secondary" size="compact" onClick={() => void handleSkipNow()}>
                Ahora no
              </Button>
            )}

            {step === "detect" && (
              <Button variant="primary" size="compact" disabled={probing || !probe} onClick={() => setStep("choose")}>
                Elegir modelo o servidor
              </Button>
            )}

            {step === "choose" && chooseMode === "local" && (
              <Button
                variant="primary"
                size="compact"
                disabled={!selectedOption || !diskCheck?.ok}
                onClick={() => selectedOption && void handleStartInstall(selectedOption)}
              >
                <IconDownload size={14} />
                Confirmar e instalar (~{selectedOption?.sizeGb ?? 0} GB)
              </Button>
            )}

            {step === "choose" && chooseMode === "server" && (
              <Button
                variant="primary"
                size="compact"
                disabled={connecting || !serverUrl.trim()}
                onClick={() => void handleConnectServer()}
              >
                {connecting ? "Conectando…" : "Guardar y conectar"}
              </Button>
            )}

            {step === "install" && isInstalling && (
              <Button variant="secondary" size="compact" onClick={() => void api.pauseLocalAiInstall()}>
                <IconPlayerPause size={14} />
                Pausar
              </Button>
            )}

            {step === "install" && progress.phase === "paused" && lastInstallOption && (
              <Button variant="primary" size="compact" onClick={() => void handleStartInstall(lastInstallOption)}>
                <IconPlayerPlay size={14} />
                Reanudar descarga
              </Button>
            )}

            {step === "result" && progress.phase === "error" && (
              <>
                <Button variant="secondary" size="compact" onClick={() => setStep("choose")}>
                  Cambiar opción
                </Button>
                {lastInstallOption && (
                  <Button variant="secondary" size="compact" onClick={() => void handleStartInstall(lastInstallOption)}>
                    <IconRefresh size={14} />
                    Reintentar
                  </Button>
                )}
                <Button variant="primary" size="compact" onClick={() => void handleSkipNow(progress.error)}>
                  Continuar sin IA
                </Button>
              </>
            )}

            {step === "result" && progress.phase === "done" && (
              <>
                <Button variant="secondary" size="compact" icon={<IconMicrophone size={14} />} onClick={() => setStep("voice")}>
                  Configurar voz local (opcional)
                </Button>
                <Button variant="primary" size="compact" onClick={onClose}>
                  Empezar con Chibi Desk
                </Button>
              </>
            )}

            {step === "voice" && !isInstallingWhisper && whisperProgress.phase !== "done" && (
              <>
                <Button variant="secondary" size="compact" onClick={() => void handleSkipNow()}>
                  Ahora no
                </Button>
                <Button
                  variant="primary"
                  size="compact"
                  icon={<IconDownload size={14} />}
                  disabled={!whisperProbe || (whisperDiskCheck ? !whisperDiskCheck.ok : false)}
                  onClick={() => void handleStartWhisperInstall()}
                >
                  {whisperProgress.phase === "error"
                    ? "Reintentar instalación"
                    : `Confirmar e instalar (~${whisperExpectedMb} MB)`}
                </Button>
              </>
            )}

            {step === "voice" && whisperProgress.phase === "done" && (
              <Button variant="primary" size="compact" onClick={onClose}>
                Empezar con Chibi Desk
              </Button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
