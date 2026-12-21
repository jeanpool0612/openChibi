import { join } from "node:path";

import { app } from "electron";

import { debug } from "../shared/logger.js";
import { createHardenedBrowserWindow } from "../shared/window-factory.js";
import { getAppStateSnapshot } from "../state/state-store.js";
import { createVoiceCaptureCancellation } from "./voice-capture-cancellation.js";
import { getVoiceMediaSession } from "./voice-device-electron.js";
import { VOICE_MEDIA_PARTITION } from "./voice-device-service.js";
import {
  VOICE_MAX_AUDIO_BYTES,
  VOICE_MIN_AUDIO_BYTES,
  type VoiceCaptureAttempt,
  type VoiceCaptureFactory,
  type VoiceCaptureRecording,
  type VoiceCaptureResult,
} from "./voice-capture.js";
import { inlineBrowserBlobToWav16kJs } from "./wav-encoder.js";

function acquireScript(inputDeviceId: string | null): string {
  const audio = inputDeviceId === null ? "true" : `{ deviceId: { exact: ${JSON.stringify(inputDeviceId)} } }`;
  return `(async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: ${audio} });
  if (globalThis.__openPetsVoiceCaptureCancelled === true) {
    for (const track of stream.getTracks()) track.stop();
    return false;
  }
  const state = { stream, recorder: null, chunks: [], stopped: false, resolveStopped: null };
  globalThis.__openPetsVoiceCapture = state;
  return true;
})()`;
}

const cancelScript = `(() => {
  globalThis.__openPetsVoiceCaptureCancelled = true;
  const state = globalThis.__openPetsVoiceCapture;
  if (state) {
    state.cancelled = true;
    if (state.recorder && state.recorder.state !== "inactive") state.recorder.stop();
    for (const track of state.stream.getTracks()) track.stop();
    state.resolveStopped?.();
  }
  return true;
})()`;

const stopScript = `(() => {
  const state = globalThis.__openPetsVoiceCapture;
  if (!state) return false;
  if (state.recorder && state.recorder.state !== "inactive") state.recorder.stop();
  else state.resolveStopped?.();
  return true;
})()`;

function recordScript(durationMs: number, silenceTimeoutMs: number): string {
  return `(async () => {
    ${inlineBrowserBlobToWav16kJs}
    const state = globalThis.__openPetsVoiceCapture;
    if (!state || globalThis.__openPetsVoiceCaptureCancelled === true) return "";
    const requestedMimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
    state.recorder = requestedMimeType ? new MediaRecorder(state.stream, { mimeType: requestedMimeType }) : new MediaRecorder(state.stream);
    state.chunks = [];
    const stopped = new Promise((resolve) => {
      state.resolveStopped = resolve;
      state.recorder.onstop = resolve;
    });
    state.recorder.ondataavailable = (event) => { if (event.data.size > 0) state.chunks.push(event.data); };
    state.recorder.start();
    const stopRecording = () => {
      if (state.recorder && state.recorder.state !== "inactive") state.recorder.stop();
      else state.resolveStopped?.();
    };
    const timer = setTimeout(stopRecording, ${durationMs});
    // Automatic end-of-speech silence detection (VAD): stops cleanly after
    // silenceTimeoutMs of silence once speech is detected (0 = manual stop only).
    const configuredSilenceMs = ${Math.max(0, Math.round(silenceTimeoutMs))};
    let audioCtx = null;
    let vadTimer = null;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (configuredSilenceMs > 0 && AudioCtx) {
        audioCtx = new AudioCtx();
        const source = audioCtx.createMediaStreamSource(state.stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        const startedAt = Date.now();
        let noiseFloor = 0.008;
        let noiseSamples = 0;
        let speechMs = 0;
        let silenceMs = 0;
        let hasSpoken = false;
        vadTimer = setInterval(() => {
          if (state.cancelled || !state.recorder || state.recorder.state === "inactive") return;
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
          const rms = Math.sqrt(sum / samples.length);
          const elapsed = Date.now() - startedAt;
          if (elapsed <= 320) {
            noiseSamples += 1;
            noiseFloor = noiseFloor + (rms - noiseFloor) / noiseSamples;
            noiseFloor = Math.min(0.035, Math.max(0.005, noiseFloor));
            return;
          }
          const threshold = Math.max(0.015, noiseFloor * 2.4);
          if (rms >= threshold) {
            speechMs += 60;
            silenceMs = 0;
            if (speechMs >= 180) hasSpoken = true;
          } else {
            silenceMs += 60;
            if (hasSpoken && silenceMs >= configuredSilenceMs) {
              stopRecording();
            } else if (!hasSpoken && elapsed >= 7000) {
              stopRecording();
            }
          }
        }, 60);
      }
    } catch (_err) {
      void _err;
    }
    await stopped;
    clearTimeout(timer);
    if (vadTimer) clearInterval(vadTimer);
    if (audioCtx) {
      try { await audioCtx.close(); } catch (_err) { void _err; }
    }
    for (const track of state.stream.getTracks()) track.stop();
    if (state.cancelled || globalThis.__openPetsVoiceCaptureCancelled === true) return "";
    const recordedMimeType = state.recorder.mimeType || "audio/webm";
    const recordedBlob = new Blob(state.chunks, { type: recordedMimeType });
    const wavBytes = await convertBlobToWav16k(recordedBlob);
    const bytes = wavBytes && wavBytes.length > 44
      ? wavBytes
      : new Uint8Array(await recordedBlob.arrayBuffer());
    const mimeType = wavBytes && wavBytes.length > 44 ? "audio/wav" : recordedMimeType;
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return JSON.stringify({ base64: btoa(binary), mimeType });
  })()`;
}

export function createElectronVoiceCaptureFactory(): VoiceCaptureFactory {
  return (durationMs, onLive, inputDeviceId) => {
    const captureHtmlPath = join(app.getAppPath(), "assets", "voice-capture.html");
    getVoiceMediaSession();
    const window = createHardenedBrowserWindow({
      show: false,
      width: 1,
      height: 1,
      webPreferences: { partition: VOICE_MEDIA_PARTITION },
    }, {
      label: "voice-capture",
      logScope: "voice",
    });
    let cancelled = false;
    let disposed = false;
    let recording: VoiceCaptureRecording | null = null;

    const execute = async <T>(script: string): Promise<T> => {
      if (window.isDestroyed()) throw new Error("Voice capture window closed unexpectedly.");
      return window.webContents.executeJavaScript(script, true) as Promise<T>;
    };
    const destroyWindow = (): void => {
      if (!window.isDestroyed()) window.destroy();
    };
    const cancelCapture = createVoiceCaptureCancellation(async () => {
      cancelled = true;
      await execute<boolean>(cancelScript).catch(() => false);
    }, destroyWindow);

    const attempt: VoiceCaptureAttempt = {
      async acquire() {
        await window.loadFile(captureHtmlPath);
        const acquired = await execute<boolean>(acquireScript(inputDeviceId));
        if (!acquired || cancelled || !onLive()) {
          await attempt.cancel();
          throw new Error("Voice capture was cancelled before microphone acquisition.");
        }
        let silenceTimeoutMs = 1500;
        try {
          silenceTimeoutMs = getAppStateSnapshot().preferences.voiceSilenceTimeoutMs;
        } catch (error) {
          debug("voice", "voiceSilenceTimeoutMs fallback to 1500ms", { error: String(error) });
        }
        debug("plugin", "voice microphone acquired", { durationMs, silenceTimeoutMs });
        const recordingResult = execute<string>(recordScript(durationMs, silenceTimeoutMs)).then((encoded) => {
          let payload: { base64?: unknown; mimeType?: unknown } = {};
          try {
            payload = JSON.parse(encoded) as { base64?: unknown; mimeType?: unknown };
          } catch {
            payload = {};
          }
          const base64 = typeof payload.base64 === "string" ? payload.base64 : "";
          const mimeType = typeof payload.mimeType === "string" && /^audio\/[A-Za-z0-9.+-]+(?:;[A-Za-z0-9=.+_-]+)*$/.test(payload.mimeType) ? payload.mimeType : "audio/webm";
          const bytes = Buffer.from(base64, "base64");
          if (bytes.byteLength < VOICE_MIN_AUDIO_BYTES) throw new Error("Voice capture produced no audio.");
          if (bytes.byteLength > VOICE_MAX_AUDIO_BYTES) throw new Error("Voice capture is too large.");
          return { bytes, mimeType } satisfies VoiceCaptureResult;
        });
        recording = {
          result: recordingResult,
          stop: async () => {
            await execute<boolean>(stopScript).catch(() => false);
            return recordingResult;
          },
          cancel: cancelCapture,
          close: cancelCapture,
        };
        return recording;
      },
      async cancel() {
        await cancelCapture();
        if (recording) await recording.cancel().catch(() => undefined);
      },
      async dispose() {
        if (disposed) return;
        disposed = true;
        await cancelCapture();
      },
    };
    return attempt;
  };
}
