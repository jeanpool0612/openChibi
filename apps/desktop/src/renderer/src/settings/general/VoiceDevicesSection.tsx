import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  IconActivity,
  IconDeviceSpeaker,
  IconMicrophone,
  IconPlayerPlay,
  IconPlayerStop,
  IconRefresh,
} from "@tabler/icons-react";

import { Button } from "../../components/ui/Button.js";
import { useI18n } from "../../i18n.js";
import { Select, SettingRow, SettingsGroup, type ChoiceOption } from "../../shell/page-kit.js";
import type { VoiceDeviceDescription, VoiceDevicesSnapshot } from "./types.js";
import "./voice-input-settings.css";

export type VoiceDevicesSectionProps = {
  readonly snapshot: VoiceDevicesSnapshot | null;
  readonly busy?: string;
  readonly isRefreshing?: boolean;
  readonly onSelectInputDevice: (deviceId: string | null) => void;
  readonly onSelectOutputDevice: (deviceId: string | null) => void;
  readonly onRefresh: () => void;
};

/** Empty string stands for "follow the system default" in the device pickers. */
const systemDefaultValue = "";

type RowNote = { readonly tone: "warning" | "error"; readonly text: string } | null;

/**
 * Microphone and speaker preferences for voice features. Each device is one
 * row with a picker; notices about permissions or a disconnected preferred
 * device sit under the row's description.
 */
export function VoiceDevicesSection({
  snapshot,
  busy,
  isRefreshing = false,
  onSelectInputDevice,
  onSelectOutputDevice,
  onRefresh,
}: VoiceDevicesSectionProps) {
  const { t } = useI18n();
  const isBusy = Boolean(busy) || isRefreshing;

  // Live local microphone level meter (RAM-only, never writes audio to disk).
  const [testingMic, setTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [activeMicLabel, setActiveMicLabel] = useState("");
  const [micTestError, setMicTestError] = useState("");
  const micResourcesRef = useRef<{
    stream: MediaStream | null;
    ctx: AudioContext | null;
    rafId: number | null;
  }>({ stream: null, ctx: null, rafId: null });
  const testingMicRef = useRef(false);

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
    testingMicRef.current = false;
    setTestingMic(false);
    setMicLevel(0);
    setActiveMicLabel("");
  }, []);

  const startMicTest = useCallback(async (overrideDeviceId?: string | null) => {
    setMicTestError("");
    stopMicTest();
    try {
      const preferredId = overrideDeviceId !== undefined
        ? overrideDeviceId
        : (snapshot?.preferredInputDeviceId ?? null);
      const preferredLabel = preferredId
        ? snapshot?.input.devices.find((d) => d.deviceId === preferredId)?.label?.trim() ?? ""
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
      const trackLabel = stream.getAudioTracks()[0]?.label?.trim() ?? "";
      const ctx = new window.AudioContext();
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => undefined);
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);

      const data = new Float32Array(analyser.fftSize);
      micResourcesRef.current = { stream, ctx, rafId: null };
      testingMicRef.current = true;
      setTestingMic(true);
      setActiveMicLabel(trackLabel);

      const tick = () => {
        analyser.getFloatTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i += 1) {
          const sample = data[i]!;
          sumSq += sample * sample;
        }
        const rms = Math.sqrt(sumSq / data.length);
        const pct = Math.min(100, Math.round(rms * 320));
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
  }, [snapshot?.input.devices, snapshot?.preferredInputDeviceId, stopMicTest]);

  useEffect(() => () => stopMicTest(), [stopMicTest]);

  const handleSelectInputDevice = (deviceId: string | null) => {
    onSelectInputDevice(deviceId);
    if (testingMicRef.current) {
      void startMicTest(deviceId);
    }
  };

  function deviceOptions(
    devices: readonly VoiceDeviceDescription[],
    preferredId: string | null,
    fallbackName: string,
  ): ChoiceOption<string>[] {
    const options: ChoiceOption<string>[] = [
      { value: systemDefaultValue, label: t("settings.voiceDevices.systemDefaultOption") },
    ];
    devices.forEach((device, index) => {
      const label = device.label.trim() ? device.label : `${fallbackName} ${index + 1}`;
      options.push({ value: device.deviceId, label });
    });
    const preferredMissing = preferredId !== null && !devices.some((device) => device.deviceId === preferredId);
    if (preferredMissing) {
      options.push({
        value: preferredId,
        label: `${preferredId} (${t("settings.voiceDevices.disconnectedOption")})`,
      });
    }
    return options;
  }

  function inputNote(): RowNote {
    if (!snapshot) return null;
    if (snapshot.inputResolution === "preferred-unavailable") {
      return { tone: "warning", text: t("settings.voiceDevices.inputDisconnectedNotice") };
    }
    if (snapshot.input.status === "requires-permission") {
      return { tone: "warning", text: t("settings.voiceDevices.inputPermissionNotice") };
    }
    if (snapshot.input.status === "unavailable" && snapshot.input.devices.length === 0) {
      return { tone: "warning", text: t("settings.voiceDevices.inputEmpty") };
    }
    return null;
  }

  function outputNote(): RowNote {
    if (!snapshot) return null;
    if (snapshot.outputSelectionStatus === "unsupported") {
      return { tone: "warning", text: t("settings.voiceDevices.outputUnsupportedBody") };
    }
    if (snapshot.outputSelectionStatus === "unavailable") {
      return { tone: "warning", text: t("settings.voiceDevices.outputCapabilityUnavailableBody") };
    }
    if (snapshot.outputResolution === "preferred-unavailable") {
      return { tone: "warning", text: t("settings.voiceDevices.outputDisconnectedNotice") };
    }
    if (snapshot.output.status === "unavailable" && snapshot.output.devices.length === 0) {
      return { tone: "warning", text: t("settings.voiceDevices.outputEnumerationUnavailable") };
    }
    return null;
  }

  function renderInputControl(): React.ReactNode {
    if (!snapshot) {
      const key = isRefreshing ? "settings.voiceDevices.status.loading" : "settings.voiceDevices.status.unavailable";
      return <span className="cc-muted">{t(key)}</span>;
    }
    return (
      <Select
        label={t("settings.voiceDevices.inputLabel")}
        options={deviceOptions(snapshot.input.devices, snapshot.preferredInputDeviceId, t("settings.voiceDevices.microphone"))}
        value={snapshot.preferredInputDeviceId ?? systemDefaultValue}
        disabled={isBusy}
        onChange={(value) => handleSelectInputDevice(value || null)}
      />
    );
  }

  function renderOutputControl(): React.ReactNode {
    if (!snapshot) {
      const key = isRefreshing ? "settings.voiceDevices.status.loading" : "settings.voiceDevices.status.unavailable";
      return <span className="cc-muted">{t(key)}</span>;
    }
    if (snapshot.outputSelectionStatus !== "supported") {
      return <span className="cc-muted">{t("settings.voiceDevices.status.osDefaultOnly")}</span>;
    }
    return (
      <Select
        label={t("settings.voiceDevices.outputLabel")}
        options={deviceOptions(snapshot.output.devices, snapshot.preferredOutputDeviceId, t("settings.voiceDevices.speaker"))}
        value={snapshot.preferredOutputDeviceId ?? systemDefaultValue}
        disabled={isBusy}
        onChange={(value) => onSelectOutputDevice(value || null)}
      />
    );
  }

  const refreshButton = (
    <button type="button" className="cc-link-button" disabled={isBusy} onClick={onRefresh}>
      <IconRefresh aria-hidden="true" />
      {isRefreshing ? t("settings.voiceDevices.refreshing") : t("settings.voiceDevices.refresh")}
    </button>
  );

  return (
    <SettingsGroup
      title={t("settings.voiceDevices.title")}
      description={t("settings.voiceDevices.subtitle")}
      actions={refreshButton}
    >
      <SettingRow
        icon={<IconMicrophone />}
        label={t("settings.voiceDevices.inputTitle")}
        description={t("settings.voiceDevices.inputNote")}
        note={inputNote()}
        control={renderInputControl()}
      />
      <SettingRow
        icon={<IconActivity />}
        label="Prueba de micrófono (nivel en tiempo real)"
        description={
          testingMic
            ? (activeMicLabel
              ? `Escuchando: ${activeMicLabel}. Habla normalmente para comprobar el nivel.`
              : "Habla normalmente para comprobar la barra de nivel.")
            : "Comprueba que el micrófono seleccionado capta tu voz antes de hablar con Chibi (solo en memoria)."
        }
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
      <SettingRow
        icon={<IconDeviceSpeaker />}
        label={t("settings.voiceDevices.outputTitle")}
        description={t("settings.voiceDevices.outputNote")}
        note={outputNote()}
        control={renderOutputControl()}
      />
    </SettingsGroup>
  );
}
