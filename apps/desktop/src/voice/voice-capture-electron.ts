import { join } from "node:path";

import { app } from "electron";

import { debug, warn } from "../shared/logger.js";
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
  type VoiceCaptureMetrics,
  type VoiceCaptureRecording,
  type VoiceCaptureResult,
} from "./voice-capture.js";
import {
  analyzePcm16Wav,
  inlineBrowserBlobToWav16kJs,
  inlineBrowserPcmToWav16kJs,
} from "./wav-encoder.js";

function acquireScript(inputDeviceId: string | null): string {
  const audio = inputDeviceId === null
    ? `{ echoCancellation: true, noiseSuppression: true, autoGainControl: true }`
    : `{ deviceId: { exact: ${JSON.stringify(inputDeviceId)} }, echoCancellation: true, noiseSuppression: true, autoGainControl: true }`;
  return `(async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: ${audio} });
  if (globalThis.__openPetsVoiceCaptureCancelled === true) {
    for (const track of stream.getTracks()) track.stop();
    return false;
  }
  const track = stream.getAudioTracks()[0] || null;
  const deviceLabel = track && typeof track.label === "string" ? track.label : "";
  const state = { stream, deviceLabel, recorder: null, chunks: [], stopped: false, resolveStopped: null, stopReason: "" };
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
  if (!state.stopReason) state.stopReason = "manual-stop";
  if (state.recorder && state.recorder.state !== "inactive") state.recorder.stop();
  else state.resolveStopped?.();
  return true;
})()`;

function recordScript(durationMs: number, silenceTimeoutMs: number): string {
  return `(async () => {
    ${inlineBrowserPcmToWav16kJs}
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
    state.recorder.start(250);
    const stopRecording = (reason) => {
      if (!state.stopReason && reason) state.stopReason = reason;
      if (state.recorder && state.recorder.state !== "inactive") state.recorder.stop();
      else state.resolveStopped?.();
    };
    const timer = setTimeout(() => stopRecording("max-duration"), ${durationMs});
    // Capture direct mono PCM in memory (guaranteed 16 kHz mono WAV without
    // WebM decode loss) and run real-delta end-of-speech silence detection (VAD).
    const configuredSilenceMs = ${Math.max(0, Math.round(silenceTimeoutMs))};
    const startedAt = Date.now();
    let audioCtx = null;
    let sourceNode = null;
    let processorNode = null;
    let zeroGainNode = null;
    let vadTimer = null;
    const pcmChunks = [];
    let pcmSampleRate = 0;
    let totalPcmSamples = 0;
    let speechMs = 0;
    let silenceMs = 0;
    let hasSpoken = false;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        audioCtx = new AudioCtx();
        if (audioCtx.state === "suspended") {
          try { await audioCtx.resume(); } catch (_err) { void _err; }
        }
        pcmSampleRate = audioCtx.sampleRate || 48000;
        const maxPcmSamples = Math.ceil(((${durationMs} + 2000) / 1000) * pcmSampleRate);
        sourceNode = audioCtx.createMediaStreamSource(state.stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 1024;
        sourceNode.connect(analyser);

        if (typeof audioCtx.createScriptProcessor === "function") {
          processorNode = audioCtx.createScriptProcessor(4096, 1, 1);
          zeroGainNode = audioCtx.createGain();
          zeroGainNode.gain.value = 0;
          processorNode.onaudioprocess = (event) => {
            if (state.cancelled || totalPcmSamples >= maxPcmSamples) return;
            const input = event.inputBuffer.getChannelData(0);
            if (!input || input.length === 0) return;
            const copy = new Float32Array(input.length);
            copy.set(input);
            pcmChunks.push(copy);
            totalPcmSamples += copy.length;
          };
          sourceNode.connect(processorNode);
          processorNode.connect(zeroGainNode);
          zeroGainNode.connect(audioCtx.destination);
        }

        if (configuredSilenceMs > 0) {
          const samples = new Float32Array(analyser.fftSize);
          let noiseFloor = 0.008;
          let noiseSamples = 0;
          let lastTickAt = Date.now();
          vadTimer = setInterval(() => {
            if (state.cancelled || !state.recorder || state.recorder.state === "inactive") return;
            const now = Date.now();
            const dt = Math.max(20, Math.min(500, now - lastTickAt));
            lastTickAt = now;
            analyser.getFloatTimeDomainData(samples);
            let sum = 0;
            for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
            const rms = Math.sqrt(sum / samples.length);
            const elapsed = now - startedAt;
            // Calibrate ambient noise only on quiet frames so a mouse click or
            // immediate first word never pushes the speech threshold too high.
            if (elapsed <= 250 && rms < 0.02) {
              noiseSamples += 1;
              noiseFloor = noiseFloor + (rms - noiseFloor) / noiseSamples;
              noiseFloor = Math.min(0.02, Math.max(0.004, noiseFloor));
              return;
            }
            const threshold = Math.max(0.012, noiseFloor * 2.2);
            if (rms >= threshold) {
              speechMs += dt;
              silenceMs = 0;
              if (speechMs >= 160) hasSpoken = true;
            } else {
              silenceMs += dt;
              if (hasSpoken && elapsed >= 600 && silenceMs >= configuredSilenceMs) {
                stopRecording("silence");
              } else if (!hasSpoken && elapsed >= 8000) {
                stopRecording("no-speech-timeout");
              }
            }
          }, 60);
        }
      }
    } catch (_err) {
      void _err;
    }
    await stopped;
    clearTimeout(timer);
    if (vadTimer) clearInterval(vadTimer);
    try {
      if (processorNode) {
        processorNode.onaudioprocess = null;
        processorNode.disconnect();
      }
      if (zeroGainNode) zeroGainNode.disconnect();
      if (sourceNode) sourceNode.disconnect();
    } catch (_err) { void _err; }
    if (audioCtx) {
      try { await audioCtx.close(); } catch (_err) { void _err; }
    }
    for (const track of state.stream.getTracks()) track.stop();
    if (state.cancelled || globalThis.__openPetsVoiceCaptureCancelled === true) return "";
    const recordedMimeType = state.recorder.mimeType || "audio/webm";
    const recordedBlob = new Blob(state.chunks, { type: recordedMimeType });
    let wavBytes = null;
    let encoder = "raw-fallback";
    if (pcmChunks.length > 0 && totalPcmSamples > 0) {
      wavBytes = encodeFloat32ChunksToWav16k(pcmChunks, pcmSampleRate);
      if (wavBytes && wavBytes.length > 44) encoder = "pcm-direct";
    }
    if (!wavBytes || wavBytes.length <= 44) {
      wavBytes = await convertBlobToWav16k(recordedBlob);
      if (wavBytes && wavBytes.length > 44) encoder = "webm-decoded";
    }
    const bytes = wavBytes && wavBytes.length > 44
      ? wavBytes
      : new Uint8Array(await recordedBlob.arrayBuffer());
    const mimeType = wavBytes && wavBytes.length > 44 ? "audio/wav" : recordedMimeType;
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return JSON.stringify({
      base64: btoa(binary),
      mimeType,
      encoder,
      speechMs: Math.round(speechMs),
      hasSpoken,
      stopReason: state.stopReason || "stopped",
      deviceLabel: state.deviceLabel || "",
      elapsedMs: Date.now() - startedAt,
    });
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
      webPreferences: {
        partition: VOICE_MEDIA_PARTITION,
        backgroundThrottling: false,
      },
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
          let payload: {
            base64?: unknown;
            mimeType?: unknown;
            encoder?: unknown;
            speechMs?: unknown;
            hasSpoken?: unknown;
            stopReason?: unknown;
            deviceLabel?: unknown;
            elapsedMs?: unknown;
          } = {};
          try {
            payload = JSON.parse(encoded) as typeof payload;
          } catch {
            payload = {};
          }
          const base64 = typeof payload.base64 === "string" ? payload.base64 : "";
          const mimeType = typeof payload.mimeType === "string" && /^audio\/[A-Za-z0-9.+-]+(?:;[A-Za-z0-9=.+_-]+)*$/.test(payload.mimeType) ? payload.mimeType : "audio/webm";
          const bytes = Buffer.from(base64, "base64");
          if (bytes.byteLength < VOICE_MIN_AUDIO_BYTES) throw new Error("Voice capture produced no audio.");
          if (bytes.byteLength > VOICE_MAX_AUDIO_BYTES) throw new Error("Voice capture is too large.");
          const wavAnalysis = mimeType === "audio/wav" ? analyzePcm16Wav(bytes) : null;
          if (!wavAnalysis) {
            warn("voice", "captured audio is not valid 16 kHz mono WAV", {
              mimeType,
              byteCount: bytes.byteLength,
              encoder: typeof payload.encoder === "string" ? payload.encoder : "unknown",
              deviceLabel: typeof payload.deviceLabel === "string" ? payload.deviceLabel : "",
            });
          }
          const metrics: VoiceCaptureMetrics = {
            durationMs: wavAnalysis?.durationMs ?? (typeof payload.elapsedMs === "number" ? Math.round(payload.elapsedMs) : 0),
            sampleRate: wavAnalysis?.sampleRate ?? 0,
            channels: wavAnalysis?.channels ?? 0,
            rms: wavAnalysis?.rms ?? 0,
            peak: wavAnalysis?.peak ?? 0,
            maxFrameRms: wavAnalysis?.maxFrameRms ?? 0,
            rmsDb: wavAnalysis?.rmsDb ?? -100,
            peakDb: wavAnalysis?.peakDb ?? -100,
            maxFrameRmsDb: wavAnalysis?.maxFrameRmsDb ?? -100,
            speechMs: typeof payload.speechMs === "number" ? Math.round(payload.speechMs) : 0,
            hasSpoken: payload.hasSpoken === true,
            stopReason: typeof payload.stopReason === "string" ? payload.stopReason : "unknown",
            deviceLabel: typeof payload.deviceLabel === "string" ? payload.deviceLabel : "",
            encoder: typeof payload.encoder === "string" ? payload.encoder : "unknown",
          };
          return { bytes, mimeType, metrics } satisfies VoiceCaptureResult;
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
