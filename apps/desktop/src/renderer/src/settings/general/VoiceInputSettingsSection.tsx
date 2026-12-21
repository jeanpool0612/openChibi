import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconCheck,
  IconClock,
  IconCpu,
  IconDownload,
  IconKeyboard,
  IconLanguage,
  IconMessages,
  IconMicrophone,
  IconPlayerPlay,
  IconPlayerStop,
  IconRefresh,
  IconSend,
  IconShieldLock,
  IconVolume,
} from "@tabler/icons-react";

import type { ControlCenterApi } from "../../../../ipc/control-center-ipc-contract.js";
import {
  checkDiskSpaceForWhisper,
  estimateWhisperInstallMb,
  LOCAL_WHISPER_MODELS,
  type LocalWhisperBackend,
  type LocalWhisperModelId,
  type LocalWhisperProbeResult,
  type LocalWhisperProgress,
} from "../../../../voice/local-whisper-contract.js";
import { Button } from "../../components/ui/Button.js";
import { Select, SettingRow, SettingsGroup, Switch, type ChoiceOption } from "../../shell/page-kit.js";
import { ShortcutRecorder } from "../ShortcutRecorder.js";
import type { PreferencePatch, SettingsState } from "../settings-types.js";
import type { VoiceDevicesSnapshot } from "./types.js";
import "./voice-input-settings.css";

function formatMb(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export function VoiceInputSettingsSection({
  api,
  settings,
  voiceDevices,
  busy,
  onPatchPreferences,
  onSaveVoiceShortcut,
}: {
  readonly api: ControlCenterApi;
  readonly settings: SettingsState | null;
  readonly voiceDevices: VoiceDevicesSnapshot | null;
  readonly busy?: string;
  readonly onPatchPreferences: (patch: PreferencePatch, successKey: string) => void;
  readonly onSaveVoiceShortcut: (accelerator: string) => void;
}) {
  const [probe, setProbe] = useState<LocalWhisperProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [selectedModel, setSelectedModel] = useState<LocalWhisperModelId>("small-q5_1");
  const [selectedBackend, setSelectedBackend] = useState<LocalWhisperBackend>("cpu");
  const [progress, setProgress] = useState<LocalWhisperProgress>({ phase: "idle", percent: null, message: "" });
  const [serverBusy, setServerBusy] = useState(false);

  // Live local microphone level meter (RAM-only, never writes audio to disk)
  const [testingMic, setTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micTestError, setMicTestError] = useState("");
  const micResourcesRef = useRef<{
    stream: MediaStream | null;
    ctx: AudioContext | null;
    rafId: number | null;
  }>({ stream: null, ctx: null, rafId: null });

  const stopMicTest = useCallback(() => {
    const res = micResourcesRef.current;
    if (res.rafId !== null) {
      cancelAnimationFrame(res.rafId);
      res.rafId = null;
    }
    if (res.stream) {
      for (const track of res.stream.getTracks()) track.stop();
      res.stream = null;
    }
    if (res.ctx) {
      void res.ctx.close().catch(() => undefined);
      res.ctx = null;
    }
    setTestingMic(false);
    setMicLevel(0);
  }, []);

  const startMicTest = useCallback(async () => {
    setMicTestError("");
    stopMicTest();
    try {
      const preferredId = voiceDevices?.preferredInputDeviceId ?? null;
      const preferredLabel = preferredId
        ? voiceDevices?.input.devices.find((d) => d.deviceId === preferredId)?.label?.trim() ?? ""
        : "";
      let stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (preferredLabel) {
        const localDevices = await navigator.mediaDevices.enumerateDevices();
        const match = localDevices.find(
          (d) => d.kind === "audioinput" && d.label.trim().toLowerCase() === preferredLabel.toLowerCase(),
        );
        if (match?.deviceId) {
          for (const track of stream.getTracks()) track.stop();
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { deviceId: { exact: match.deviceId } },
          });
        }
      }
      const AudioCtx = window.AudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      micResourcesRef.current = { stream, ctx, rafId: null };
      setTestingMic(true);

      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i += 1) {
          const normalized = (data[i]! - 128) / 128;
          sumSq += normalized * normalized;
        }
        const rms = Math.sqrt(sumSq / data.length);
        const pct = Math.min(100, Math.round(rms * 260));
        setMicLevel(pct);
        micResourcesRef.current.rafId = requestAnimationFrame(tick);
      };
      micResourcesRef.current.rafId = requestAnimationFrame(tick);
    } catch (err) {
      stopMicTest();
      setMicTestError(
        err instanceof Error && err.message
          ? `No se pudo abrir el micrófono: ${err.message}`
          : "No se pudo acceder al micrófono. Comprueba los permisos de Windows.",
      );
    }
  }, [stopMicTest, voiceDevices?.preferredInputDeviceId]);

  useEffect(() => () => stopMicTest(), [stopMicTest]);

  const refreshProbe = useCallback(async () => {
    setProbing(true);
    try {
      const next = await api.probeLocalWhisper();
      setProbe(next);
      setSelectedModel(next.installedModelId ?? "small-q5_1");
      setSelectedBackend(next.installedBackend ?? next.recommendedBackend);
    } catch (error) {
      void error;
    } finally {
      setProbing(false);
    }
  }, [api]);

  useEffect(() => {
    void refreshProbe();
    return api.onLocalWhisperProgress((next) => {
      setProgress(next);
      if (next.phase === "done" || next.phase === "error" || next.phase === "cancelled") {
        void refreshProbe();
      }
    });
  }, [api, refreshProbe]);

  const isInstalling = progress.phase === "checking-space"
    || progress.phase === "downloading-binary"
    || progress.phase === "extracting-binary"
    || progress.phase === "downloading-model"
    || progress.phase === "starting-server"
    || progress.phase === "configuring";

  const expectedMb = useMemo(() => {
    const reuseBinary = Boolean(probe?.binaryInstalled && probe.installedBackend === selectedBackend);
    return estimateWhisperInstallMb(selectedModel, selectedBackend, reuseBinary);
  }, [probe, selectedModel, selectedBackend]);

  const diskCheck = useMemo(() => {
    if (!probe) return null;
    return checkDiskSpaceForWhisper(probe.freeDiskGb, expectedMb);
  }, [probe, expectedMb]);

  const handleInstall = async () => {
    setProgress({
      phase: "checking-space",
      percent: 2,
      message: "Preparando instalación de Whisper local…",
      modelId: selectedModel,
      backend: selectedBackend,
    });
    const finalProgress = await api.installLocalWhisper({
      modelId: selectedModel,
      backend: selectedBackend,
    });
    setProgress(finalProgress);
    await refreshProbe();
  };

  const handleToggleServer = async () => {
    setServerBusy(true);
    try {
      const next = probe?.running ? await api.stopLocalWhisper() : await api.startLocalWhisper();
      setProbe(next);
    } catch (err) {
      setProgress({
        phase: "error",
        percent: null,
        message: "No se pudo cambiar el estado del servidor de voz.",
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setServerBusy(false);
    }
  };

  const languageOptions: ChoiceOption<SettingsState["preferences"]["voiceInputLanguage"]>[] = [
    { value: "es", label: "Español (por defecto)" },
    { value: "en", label: "Inglés" },
    { value: "auto", label: "Automático (detectar)" },
  ];

  const sendModeOptions: ChoiceOption<"draft" | "auto">[] = [
    { value: "auto", label: "Enviar directamente al asistente (recomendado)" },
    { value: "draft", label: "Mostrar en el chat para editar" },
  ];

  const silenceTimeoutOptions: ChoiceOption<SettingsState["preferences"]["voiceSilenceTimeoutMs"]>[] = [
    { value: 1000, label: "1 segundo (rápido)" },
    { value: 1500, label: "1,5 segundos (recomendado)" },
    { value: 2000, label: "2 segundos" },
    { value: 3000, label: "3 segundos (pausas largas)" },
    { value: 0, label: "Manual (pulsar micrófono para enviar)" },
  ];

  const locked = !settings || Boolean(busy);
  const prefs = settings?.preferences;

  return (
    <>
      <SettingsGroup
        title="Prueba de micrófono"
        description="Comprueba que tu micrófono capta voz antes de hablar con Chibi. El audio se analiza solo en memoria y nunca se guarda en disco."
      >
        <SettingRow
          icon={<IconMicrophone />}
          label="Nivel de entrada en tiempo real"
          description={testingMic ? "Habla normalmente para comprobar la barra de nivel." : "Pulsa «Probar micrófono» para ver el nivel en directo."}
          note={micTestError ? { tone: "error", text: micTestError } : null}
          control={(
            <div className="cc-voice-meter-box">
              <div className="cc-voice-meter-row">
                <Button
                  variant={testingMic ? "secondary" : "primary"}
                  size="compact"
                  icon={testingMic ? <IconPlayerStop size={14} /> : <IconPlayerPlay size={14} />}
                  onClick={() => (testingMic ? stopMicTest() : void startMicTest())}
                >
                  {testingMic ? "Detener prueba" : "Probar micrófono"}
                </Button>
                <div className="cc-voice-meter-track" aria-label="Nivel de micrófono">
                  <div className="cc-voice-meter-fill" style={{ width: `${micLevel}%` }} />
                </div>
                <span className="cc-voice-meter-pct">{micLevel}%</span>
              </div>
            </div>
          )}
        />
      </SettingsGroup>

      <SettingsGroup
        title="Reconocimiento de voz local (Whisper)"
        description="Convierte tu voz a texto 100 % en tu equipo usando whisper.cpp (sin nube, sin Python y sin enviar grabaciones fuera de tu PC)."
        actions={(
          <button
            type="button"
            className="cc-link-button"
            disabled={probing || isInstalling}
            onClick={() => void refreshProbe()}
          >
            <IconRefresh aria-hidden="true" />
            {probing ? "Comprobando…" : "Actualizar"}
          </button>
        )}
      >
        <div className="cc-whisper-card">
          <div className="cc-whisper-header">
            <div className="cc-whisper-badges">
              <span className={`cc-whisper-badge ${probe?.running ? "is-ok" : probe?.installed ? "is-warn" : ""}`}>
                {probe?.running
                  ? "Servidor activo (127.0.0.1:8178)"
                  : probe?.installed
                    ? "Instalado (se inicia al hablar)"
                    : "Sin instalar"}
              </span>
              {probe && (
                <span className="cc-whisper-badge">
                  <IconCpu size={13} />
                  {probe.hasNvidiaGpu ? `GPU NVIDIA: ${probe.gpuName}` : "Modo CPU"}
                </span>
              )}
              {probe && (
                <span className="cc-whisper-badge">
                  Libre en {probe.targetDrive}: {probe.freeDiskGb} GB
                </span>
              )}
            </div>
          </div>

          <div className="cc-whisper-models">
            {LOCAL_WHISPER_MODELS.map((model) => {
              const selected = selectedModel === model.id;
              const isInstalledModel = probe?.installedModelId === model.id;
              return (
                <button
                  key={model.id}
                  type="button"
                  disabled={isInstalling}
                  className={`cc-whisper-model-option ${selected ? "is-selected" : ""}`}
                  onClick={() => setSelectedModel(model.id)}
                >
                  <div className="cc-whisper-model-top">
                    <span>{model.label}</span>
                    <span>
                      ~{model.modelSizeMb} MB
                      {isInstalledModel ? " · Instalado" : ""}
                    </span>
                  </div>
                  <div className="cc-whisper-model-desc">{model.description}</div>
                </button>
              );
            })}
          </div>

          {probe?.hasNvidiaGpu && (
            <div className="cc-whisper-actions">
              <span style={{ fontSize: 12.5, color: "var(--cc-muted)" }}>Aceleración:</span>
              <Select
                label="Aceleración de Whisper"
                value={selectedBackend}
                disabled={isInstalling}
                options={[
                  { value: "cuda", label: "GPU NVIDIA (CUDA · más rápido, ~360 MB motor)" },
                  { value: "cpu", label: "CPU (más ligero, ~25 MB motor)" },
                ]}
                onChange={(val) => setSelectedBackend(val as LocalWhisperBackend)}
              />
            </div>
          )}

          {diskCheck && !diskCheck.ok && (
            <div className="cc-whisper-note is-error">
              Espacio insuficiente en {probe?.targetDrive ?? "el disco"}: se necesitan ~{diskCheck.requiredMb} MB libres y quedan {diskCheck.freeDiskMb} MB.
            </div>
          )}

          {isInstalling && (
            <div className="cc-whisper-progress">
              <div className="cc-whisper-progress-track">
                <div
                  className="cc-whisper-progress-fill"
                  style={{ width: `${progress.percent ?? 15}%` }}
                />
              </div>
              <div className="cc-whisper-progress-meta">
                <span>{progress.message}</span>
                <span>
                  {progress.downloadedBytes && progress.totalBytes
                    ? `${formatMb(progress.downloadedBytes)} / ${formatMb(progress.totalBytes)}`
                    : progress.percent !== null
                      ? `${progress.percent}%`
                      : "En curso…"}
                </span>
              </div>
            </div>
          )}

          {progress.phase === "done" && (
            <div className="cc-whisper-note is-ok">
              <IconCheck size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
              {progress.message}
            </div>
          )}

          {progress.phase === "error" && (
            <div className="cc-whisper-note is-error">
              {progress.error || progress.message}
            </div>
          )}

          <div className="cc-whisper-actions">
            {!isInstalling ? (
              <>
                <Button
                  variant="primary"
                  size="compact"
                  icon={<IconDownload size={14} />}
                  disabled={!probe || (diskCheck ? !diskCheck.ok : false)}
                  onClick={() => void handleInstall()}
                >
                  {probe?.installed
                    ? `Instalar / actualizar (~${expectedMb} MB)`
                    : `Instalar voz local (~${expectedMb} MB)`}
                </Button>
                {probe?.installed && (
                  <Button
                    variant="secondary"
                    size="compact"
                    icon={probe.running ? <IconPlayerStop size={14} /> : <IconPlayerPlay size={14} />}
                    disabled={serverBusy}
                    onClick={() => void handleToggleServer()}
                  >
                    {probe.running ? "Detener servidor" : "Iniciar servidor"}
                  </Button>
                )}
              </>
            ) : (
              <Button
                variant="secondary"
                size="compact"
                onClick={() => void api.cancelLocalWhisper()}
              >
                Cancelar instalación
              </Button>
            )}
          </div>

          <div className="cc-whisper-note is-info">
            <IconShieldLock size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
            Privacidad: tus grabaciones de voz se transcriben localmente en <code>127.0.0.1:8178</code> y no se guardan en disco.
          </div>
        </div>
      </SettingsGroup>

      {prefs && (
        <SettingsGroup
          title="Hablar con Chibi"
          description="Controla el idioma de reconocimiento, cómo se envía el texto reconocido y si quieres que Chibi también responda en voz alta."
        >
          <SettingRow
            icon={<IconLanguage />}
            label="Idioma de reconocimiento"
            description="Idioma que se indica a Whisper al transcribir tu voz."
            control={(
              <Select
                label="Idioma de reconocimiento"
                value={prefs.voiceInputLanguage}
                disabled={locked}
                options={languageOptions}
                onChange={(voiceInputLanguage) => onPatchPreferences({ voiceInputLanguage }, "cc.settings.toast.saved")}
              />
            )}
          />
          <SettingRow
            icon={<IconSend />}
            label="Al terminar de hablar"
            description="Elige si quieres revisar y editar el texto en el chat antes de enviarlo o mandarlo directamente al asistente."
            control={(
              <Select
                label="Al terminar de hablar"
                value={prefs.voiceAutoSend ? "auto" : "draft"}
                disabled={locked}
                options={sendModeOptions}
                onChange={(mode) => onPatchPreferences({ voiceAutoSend: mode === "auto" }, "cc.settings.toast.saved")}
              />
            )}
          />
          <SettingRow
            icon={<IconClock />}
            label="Pausa de silencio para enviar"
            description="Tiempo de silencio tras dejar de hablar antes de detener la grabación y enviar automáticamente."
            control={(
              <Select
                label="Pausa de silencio para enviar"
                value={prefs.voiceSilenceTimeoutMs}
                disabled={locked}
                options={silenceTimeoutOptions}
                onChange={(voiceSilenceTimeoutMs) => onPatchPreferences({ voiceSilenceTimeoutMs }, "cc.settings.toast.saved")}
              />
            )}
          />
          <SettingRow
            icon={<IconMessages />}
            label="Conversación continua (manos libres)"
            description="Al terminar de responder Chibi, el micrófono vuelve a escuchar automáticamente para seguir hablando sin volver a pulsarlo (se detiene al guardar silencio o pulsar parar)."
            control={(
              <Switch
                label="Conversación continua (manos libres)"
                checked={prefs.voiceContinuousMode}
                disabled={locked || !prefs.voiceAutoSend}
                onChange={(voiceContinuousMode) => onPatchPreferences({ voiceContinuousMode }, "cc.settings.toast.saved")}
              />
            )}
          />
          <SettingRow
            icon={<IconMicrophone />}
            label="Botón de micrófono sobre Chibi"
            description="Muestra el botón de micrófono junto al icono de chat sobre la mascota."
            control={(
              <Switch
                label="Botón de micrófono sobre Chibi"
                checked={prefs.showTalkButton}
                disabled={locked}
                onChange={(showTalkButton) => onPatchPreferences({ showTalkButton }, "cc.settings.toast.saved")}
              />
            )}
          />
          <SettingRow
            icon={<IconKeyboard />}
            label="Atajo global de voz"
            description="Pulsa este atajo desde cualquier ventana para empezar o detener una grabación de voz con Chibi."
            control={(
              <ShortcutRecorder
                accelerator={prefs.voiceAssistantShortcut}
                disabled={locked}
                clearable
                label="Atajo global de voz"
                onCapture={(accelerator) => onSaveVoiceShortcut(accelerator)}
                onClear={() => onSaveVoiceShortcut("")}
              />
            )}
          />
          <SettingRow
            icon={<IconVolume />}
            label="Chibi responde también en voz alta"
            description="Opcional (desactivado por defecto). Lee las respuestas frase a frase usando la voz del sistema de Windows."
            control={(
              <Switch
                label="Chibi responde también en voz alta"
                checked={prefs.voiceSpokenRepliesEnabled}
                disabled={locked}
                onChange={(voiceSpokenRepliesEnabled) => onPatchPreferences({ voiceSpokenRepliesEnabled }, "cc.settings.toast.saved")}
              />
            )}
          />
        </SettingsGroup>
      )}
    </>
  );
}
