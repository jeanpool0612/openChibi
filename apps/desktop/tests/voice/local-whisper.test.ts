import assert from "node:assert/strict";
import test from "node:test";

import {
  checkDiskSpaceForWhisper,
  estimateWhisperInstallMb,
  selectWhisperReleaseAsset,
  type WhisperReleaseAsset,
} from "../../src/voice/local-whisper-contract.js";
import {
  createDefaultState,
  migrateLegacyVoiceAutoSendDefault,
  normalizePreferences,
} from "../../src/state/state-normalization.js";
import { validatePreferencePatch } from "../../src/state/preference-patch.js";
import { VoiceAssistantSession } from "../../src/voice/voice-assistant-session.js";
import { HostVoiceInput, VoiceAssistantHostController } from "../../src/voice/voice-assistant-host-core.js";
import { VoiceMicrophoneArbiter } from "../../src/voice/voice-microphone-arbiter.js";
import { VoicePrivacyIndicator } from "../../src/voice/voice-privacy-indicator.js";
import { VoiceCaptureService } from "../../src/voice/voice-capture.js";
import { VoiceDeviceService } from "../../src/voice/voice-device-service.js";
import { analyzePcm16Wav, encodePcm16MonoWav } from "../../src/voice/wav-encoder.js";
import {
  filterWhisperTranscript,
  isNearSilentAudio,
  VOICE_NO_SPEECH_MESSAGE,
} from "../../src/voice/voice-transcript-filter.js";
import { HostProviderService, createProviderOperationSnapshot } from "../../src/providers/provider-service.js";
import type { PluginSecretsStore } from "../../src/state/plugin-secrets.js";

const sampleReleaseAssets: readonly WhisperReleaseAsset[] = [
  { name: "whisper-bin-Win32.zip", browser_download_url: "https://example.test/win32.zip", size: 20 * 1024 * 1024 },
  { name: "whisper-bin-arm64.zip", browser_download_url: "https://example.test/arm64.zip", size: 22 * 1024 * 1024 },
  { name: "whisper-bin-x64.zip", browser_download_url: "https://example.test/cpu-x64.zip", size: 25 * 1024 * 1024 },
  { name: "whisper-cublas-12.4.0-bin-x64.zip", browser_download_url: "https://example.test/cuda12-x64.zip", size: 350 * 1024 * 1024 },
];

test("selectWhisperReleaseAsset chooses CUDA on NVIDIA and CPU otherwise", () => {
  const cuda = selectWhisperReleaseAsset(sampleReleaseAssets, true);
  assert.ok(cuda);
  assert.equal(cuda.backend, "cuda");
  assert.equal(cuda.name, "whisper-cublas-12.4.0-bin-x64.zip");

  const cpu = selectWhisperReleaseAsset(sampleReleaseAssets, false);
  assert.ok(cpu);
  assert.equal(cpu.backend, "cpu");
  assert.equal(cpu.name, "whisper-bin-x64.zip");
});

test("checkDiskSpaceForWhisper and estimateWhisperInstallMb calculate space safely", () => {
  assert.equal(estimateWhisperInstallMb("small-q5_1", "cpu", false), 215);
  assert.equal(estimateWhisperInstallMb("small-q5_1", "cpu", true), 190);
  assert.equal(estimateWhisperInstallMb("base-q5_1", "cuda", false), 420);

  const okSpace = checkDiskSpaceForWhisper(5, 215);
  assert.equal(okSpace.ok, true);
  assert.equal(okSpace.deficitMb, 0);

  const lowSpace = checkDiskSpaceForWhisper(0.2, 550);
  assert.equal(lowSpace.ok, false);
  assert.ok(lowSpace.deficitMb > 0);
});

test("voice preferences default to Spanish, auto-send, 1.5s silence, continuous off, and spoken replies disabled", () => {
  const state = createDefaultState();
  assert.equal(state.preferences.voiceInputLanguage, "es");
  assert.equal(state.preferences.voiceAutoSend, true);
  assert.equal(state.preferences.voiceSilenceTimeoutMs, 1500);
  assert.equal(state.preferences.voiceContinuousMode, false);
  assert.equal(state.preferences.voiceSpokenRepliesEnabled, false);

  const valid = validatePreferencePatch({
    voiceInputLanguage: "auto",
    voiceAutoSend: false,
    voiceSilenceTimeoutMs: 2000,
    voiceContinuousMode: true,
    voiceSpokenRepliesEnabled: true,
  });
  assert.deepEqual(valid, {
    voiceInputLanguage: "auto",
    voiceAutoSend: false,
    voiceSilenceTimeoutMs: 2000,
    voiceContinuousMode: true,
    voiceSpokenRepliesEnabled: true,
  });

  assert.throws(() => validatePreferencePatch({ voiceInputLanguage: "fr" }));
  assert.throws(() => validatePreferencePatch({ voiceAutoSend: "yes" }));
  assert.throws(() => validatePreferencePatch({ voiceSilenceTimeoutMs: 1234 }));
  assert.throws(() => validatePreferencePatch({ voiceContinuousMode: "on" }));
  assert.throws(() => validatePreferencePatch({ voiceSpokenRepliesEnabled: 1 }));
});

test("VoiceAssistantSession drafts transcript when onTranscriptReady returns drafted", async () => {
  let draftedText = "";
  let assistantCalled = false;
  let ttsCalled = false;

  const session = new VoiceAssistantSession({
    microphoneArbiter: new VoiceMicrophoneArbiter(),
    input: {
      listen: async () => ({ status: "completed", final: "Pon un temporizador de 10 minutos" }),
      cancel: async () => undefined,
    },
    assistant: {
      subscribe: () => () => undefined,
      startTurn: async () => {
        assistantCalled = true;
        return { status: "completed", response: "Hecho." };
      },
    },
    synthesizer: {
      synthesize: async () => {
        ttsCalled = true;
        return { kind: "system", text: "Hecho." };
      },
    },
    player: {
      play: async () => undefined,
      stop: async () => undefined,
    },
    onTranscriptReady: (text) => {
      draftedText = text;
      return "drafted";
    },
    shouldSpeakResponse: () => false,
  });

  const ended = new Promise<void>((resolve) => {
    session.subscribe((event) => {
      if (event.type === "ended") resolve();
    });
  });

  await session.start();
  await ended;

  assert.equal(draftedText, "Pon un temporizador de 10 minutos");
  assert.equal(assistantCalled, false);
  assert.equal(ttsCalled, false);
});

test("VoiceAssistantSession skips TTS when shouldSpeakResponse returns false", async () => {
  let assistantPrompt = "";
  let ttsCalled = false;
  let playerCalled = false;

  const session = new VoiceAssistantSession({
    microphoneArbiter: new VoiceMicrophoneArbiter(),
    input: {
      listen: async () => ({ status: "completed", final: "¿Cómo está el PC?" }),
      cancel: async () => undefined,
    },
    assistant: {
      subscribe: () => () => undefined,
      startTurn: async (_cid, text) => {
        assistantPrompt = text;
        return { status: "completed", response: "Todo en orden." };
      },
    },
    synthesizer: {
      synthesize: async () => {
        ttsCalled = true;
        return { kind: "system", text: "Todo en orden." };
      },
    },
    player: {
      play: async () => {
        playerCalled = true;
      },
      stop: async () => undefined,
    },
    onTranscriptReady: () => "send",
    shouldSpeakResponse: () => false,
  });

  const ended = new Promise<void>((resolve) => {
    session.subscribe((event) => {
      if (event.type === "ended") resolve();
    });
  });

  await session.start();
  await ended;

  assert.equal(assistantPrompt, "¿Cómo está el PC?");
  assert.equal(ttsCalled, false);
  assert.equal(playerCalled, false);
});

test("VoiceAssistantSession continuous mode listens again after reply and ends cleanly on silent follow-up", async () => {
  const heard: string[] = [];
  const errors: string[] = [];
  const utterances = ["Hola Chibi", "¿Qué hora es?", "[BLANK_AUDIO]"];
  let listenCount = 0;

  const session = new VoiceAssistantSession({
    microphoneArbiter: new VoiceMicrophoneArbiter(),
    input: {
      listen: async () => {
        const next = utterances[listenCount++] ?? "";
        return { status: "completed", final: next };
      },
      cancel: async () => undefined,
    },
    assistant: {
      subscribe: () => () => undefined,
      startTurn: async (_cid, text) => {
        heard.push(text);
        return { status: "completed", response: `Respuesta a ${text}` };
      },
    },
    synthesizer: {
      synthesize: async () => ({ kind: "system", text: "" }),
    },
    player: {
      play: async () => undefined,
      stop: async () => undefined,
    },
    onTranscriptReady: () => "send",
    shouldSpeakResponse: () => false,
    shouldContinueConversation: () => true,
  });

  const ended = new Promise<void>((resolve) => {
    session.subscribe((event) => {
      if (event.type === "error") errors.push(event.message);
      if (event.type === "ended") resolve();
    });
  });

  await session.start();
  await ended;

  assert.deepEqual(heard, ["Hola Chibi", "¿Qué hora es?"]);
  assert.equal(listenCount, 3);
  assert.deepEqual(errors, []);
  assert.equal(session.snapshot().status, "ended");
});

test("VoiceAssistantHostController cancels recording on second click when auto-silence is enabled", async () => {
  let endedCount = 0;
  let submittedCount = 0;
  let shutdownCount = 0;

  const controller = new VoiceAssistantHostController(() => ({
    sessionId: 1,
    session: {
      snapshot: () => ({
        status: "active",
        activity: "listening",
        muted: false,
        conversationId: "c1",
        generation: 1,
        turnId: "t1",
        userTranscript: null,
        assistantTranscript: null,
        interruptionCount: 0,
        error: null,
        canSubmitRecording: true,
      }),
      subscribe: () => () => undefined,
      start: async () => undefined,
      retry: async () => undefined,
      mute: async () => undefined,
      unmute: async () => undefined,
      interrupt: async () => undefined,
      submitInput: async () => {
        submittedCount += 1;
        return true;
      },
      end: async () => {
        endedCount += 1;
      },
      shutdown: async () => undefined,
    },
    shutdown: async () => {
      shutdownCount += 1;
    },
  }), {
    shouldCancelOnSecondToggle: () => true,
  });

  await controller.toggle();
  const second = await controller.toggle();

  assert.equal(second, null);
  assert.equal(endedCount, 1);
  assert.equal(shutdownCount, 1);
  assert.equal(submittedCount, 0);
});

test("HostProviderService.transcribe forwards language=es and omits auto", async () => {
  const capturedLanguages: Array<string | null> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const form = init?.body as FormData;
    const lang = form.get("language");
    capturedLanguages.push(typeof lang === "string" ? lang : null);
    return new Response(JSON.stringify({ text: "hola chibi" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const service = new HostProviderService({} as PluginSecretsStore, { fetchImpl: fakeFetch });
  const snapshot = createProviderOperationSnapshot(
    {
      id: "local-whisper-cpp",
      label: "Whisper local",
      adapter: "openai-compatible-transcription",
      baseUrl: "http://127.0.0.1:8178/v1",
      model: "small-q5_1",
    },
    "stt",
  );

  const esText = await service.transcribe(snapshot, new Uint8Array([1, 2, 3, 4]), "audio/wav", undefined, "es");
  const autoText = await service.transcribe(snapshot, new Uint8Array([1, 2, 3, 4]), "audio/wav", undefined, "auto");

  assert.equal(esText, "hola chibi");
  assert.equal(autoText, "hola chibi");
  assert.deepEqual(capturedLanguages, ["es", null]);
});

test("analyzePcm16Wav and isNearSilentAudio distinguish silence from short speech with trailing pause", () => {
  // 2 seconds of dead silence at 16 kHz mono
  const silentPcm = new Float32Array(32_000);
  const silentWav = encodePcm16MonoWav(silentPcm, 16_000);
  const silentAnalysis = analyzePcm16Wav(silentWav);
  assert.ok(silentAnalysis);
  assert.equal(silentAnalysis.sampleRate, 16_000);
  assert.equal(silentAnalysis.channels, 1);
  assert.equal(silentAnalysis.durationMs, 2_000);
  assert.equal(silentAnalysis.peak, 0);
  assert.equal(isNearSilentAudio(silentAnalysis).silent, true);

  // 0.4 s spoken word ("Hola") followed by 1.6 s trailing silence (2.0 s total)
  const speechPcm = new Float32Array(32_000);
  for (let i = 0; i < 6_400; i += 1) {
    speechPcm[i] = 0.08 * Math.sin((2 * Math.PI * 220 * i) / 16_000);
  }
  const speechWav = encodePcm16MonoWav(speechPcm, 16_000);
  const speechAnalysis = analyzePcm16Wav(speechWav);
  assert.ok(speechAnalysis);
  assert.equal(speechAnalysis.durationMs, 2_000);
  assert.ok(speechAnalysis.peak >= 0.07);
  assert.ok(speechAnalysis.maxFrameRms >= 0.04);
  assert.equal(isNearSilentAudio(speechAnalysis).silent, false);
});

test("filterWhisperTranscript discards bracketed non-speech and classic hallucinations while keeping real speech", () => {
  const hallucinations = [
    "[Silencio de la cámara]",
    "[Silencio]",
    "[Música]",
    "[Música de fondo]",
    "[BLANK_AUDIO]",
    "(Silencio de la cámara)",
    "Gracias por ver el vídeo",
    "¡Gracias por ver este video!",
    "Suscríbete al canal.",
    "Subtítulos realizados por la comunidad de Amara.org",
    "Thank you for watching.",
    "...",
    "   ",
  ];
  for (const sample of hallucinations) {
    const res = filterWhisperTranscript(sample);
    assert.equal(res.discarded, true, `Expected hallucination to be discarded: ${sample}`);
    assert.equal(res.text, "");
  }

  const realSpeech = [
    "Hola Chibi",
    "Pon un temporizador de 5 minutos",
    "Gracias",
    "¿Qué tal va la CPU?",
    "Abre el guardián del PC",
  ];
  for (const sample of realSpeech) {
    const res = filterWhisperTranscript(sample);
    assert.equal(res.discarded, false, `Expected real speech to be preserved: ${sample}`);
    assert.equal(res.text, sample);
  }
});

test("HostVoiceInput skips Whisper on silent audio and discards Whisper hallucinations cleanly", async () => {
  const silentWav = encodePcm16MonoWav(new Float32Array(16_000), 16_000);
  const speechPcm = new Float32Array(16_000);
  for (let i = 0; i < 8_000; i += 1) speechPcm[i] = 0.1 * Math.sin((2 * Math.PI * 300 * i) / 16_000);
  const speechWav = encodePcm16MonoWav(speechPcm, 16_000);

  let transcribeCalls = 0;
  let capturedDeviceId: string | null = null;
  let nextWav = silentWav;
  let nextAnalysis = analyzePcm16Wav(silentWav)!;

  const arbiter = new VoiceMicrophoneArbiter();
  const capture = new VoiceCaptureService(
    (_durationMs, onLive, inputDeviceId) => ({
      acquire: async () => {
        capturedDeviceId = inputDeviceId;
        onLive();
        const result = Promise.resolve({
          bytes: nextWav,
          mimeType: "audio/wav",
          metrics: {
            durationMs: nextAnalysis.durationMs,
            sampleRate: nextAnalysis.sampleRate,
            channels: nextAnalysis.channels,
            rms: nextAnalysis.rms,
            peak: nextAnalysis.peak,
            maxFrameRms: nextAnalysis.maxFrameRms,
            rmsDb: nextAnalysis.rmsDb,
            peakDb: nextAnalysis.peakDb,
            maxFrameRmsDb: nextAnalysis.maxFrameRmsDb,
            speechMs: 0,
            hasSpoken: false,
            stopReason: "no-speech-timeout",
            deviceLabel: "Test Mic",
            encoder: "pcm-direct",
          },
        });
        return { result, stop: async () => result, cancel: async () => undefined, close: async () => undefined };
      },
      cancel: async () => undefined,
      dispose: async () => undefined,
    }),
    new VoicePrivacyIndicator(() => ({ show: () => undefined, hide: () => undefined, destroy: () => undefined })),
    { microphoneArbiter: arbiter },
  );

  const devices = new VoiceDeviceService({
    enumerate: async () => [{ deviceId: "mic-usb-1", kind: "audioinput", label: "USB Mic" }],
    getPreferences: () => ({ preferredInputDeviceId: "mic-usb-1", preferredOutputDeviceId: null }),
  });

  const provider = {
    snapshot: async () => createProviderOperationSnapshot(
      { id: "local-whisper-cpp", label: "Whisper local", adapter: "openai-compatible-transcription", baseUrl: "http://127.0.0.1:8178/v1", model: "small-q5_1" },
      "stt",
    ),
    transcribe: async () => {
      transcribeCalls += 1;
      return "[Silencio de la cámara]";
    },
  } as unknown as HostProviderService;

  const input = new HostVoiceInput(provider, capture, devices, { getLanguage: () => "es" });
  const reservation = arbiter.reserve("assistant-session");

  // 1) Near-silent audio must NOT even invoke whisper.cpp
  const silentRes = await input.listen({ requestId: "req-1", signal: new AbortController().signal, reservation });
  assert.deepEqual(silentRes, { status: "completed", final: "" });
  assert.equal(transcribeCalls, 0);
  assert.equal(capturedDeviceId, "mic-usb-1");

  // 2) Loud audio that still produces a Whisper hallucination must be discarded cleanly
  nextWav = speechWav;
  nextAnalysis = analyzePcm16Wav(speechWav)!;
  const hallucinationRes = await input.listen({ requestId: "req-2", signal: new AbortController().signal, reservation });
  assert.deepEqual(hallucinationRes, { status: "completed", final: "" });
  assert.equal(transcribeCalls, 1);
  arbiter.releaseReservation(reservation);

  // 3) Session pauses with Spanish "No te he oído bien." and never sends to assistant
  let assistantCalled = false;
  const errors: string[] = [];
  const session = new VoiceAssistantSession({
    microphoneArbiter: new VoiceMicrophoneArbiter(),
    input: {
      listen: async () => ({ status: "completed", final: "[Silencio de la cámara]" }),
      cancel: async () => undefined,
    },
    assistant: {
      subscribe: () => () => undefined,
      startTurn: async () => {
        assistantCalled = true;
        return { status: "completed", response: "No debería llamarse" };
      },
    },
    synthesizer: { synthesize: async () => ({ kind: "system", text: "" }) },
    player: { play: async () => undefined, stop: async () => undefined },
  });
  const paused = new Promise<void>((resolve) => {
    session.subscribe((event) => {
      if (event.type === "error") errors.push(event.message);
      if (event.type === "snapshot" && event.snapshot.status === "paused") resolve();
    });
  });
  await session.start();
  await paused;
  assert.equal(assistantCalled, false);
  assert.deepEqual(errors, [VOICE_NO_SPEECH_MESSAGE]);
  await session.shutdown();
});

test("legacy v0.2.0 voiceAutoSend=false migrates once to true even after default preference spread, while preserving later user opt-out", () => {
  const fresh = createDefaultState();
  assert.equal(fresh.preferences.voiceAutoSend, true);
  assert.equal(fresh.preferences.voiceAutoSendDefaultMigrated, undefined);

  // Simulate exact startup spread in normalizeStateWithMeta:
  // normalizePreferences({ ...defaultState.preferences, ...persistedV020Prefs })
  const persistedV020Prefs = { voiceAutoSend: false };
  const loadedV020 = {
    ...fresh,
    preferences: normalizePreferences({
      ...fresh.preferences,
      ...persistedV020Prefs,
    }),
  };
  assert.equal(loadedV020.preferences.voiceAutoSend, false);
  assert.equal(loadedV020.preferences.voiceAutoSendDefaultMigrated, undefined);

  const firstRun = migrateLegacyVoiceAutoSendDefault(loadedV020);
  assert.equal(firstRun.migrated, true);
  assert.equal(firstRun.state.preferences.voiceAutoSend, true);
  assert.equal(firstRun.state.preferences.voiceAutoSendDefaultMigrated, true);

  // Later, if the user explicitly disables auto-send in Settings, restarts must keep it false
  const reloadedAfterOptOut = {
    ...firstRun.state,
    preferences: normalizePreferences({
      ...fresh.preferences,
      ...firstRun.state.preferences,
      voiceAutoSend: false,
    }),
  };
  const nextRun = migrateLegacyVoiceAutoSendDefault(reloadedAfterOptOut);
  assert.equal(nextRun.migrated, false);
  assert.equal(nextRun.state.preferences.voiceAutoSend, false);
  assert.equal(nextRun.state.preferences.voiceAutoSendDefaultMigrated, true);
});

test("with voiceAutoSend enabled, voice transcript expands chat, sends automatically, and leaves input box empty", async () => {
  let chatExpanded = false;
  let draftBoxValue = "";
  const sentMessages: string[] = [];
  const emittedUserTranscripts: string[] = [];
  const emittedAssistantTranscripts: string[] = [];
  const voiceAutoSend = createDefaultState().preferences.voiceAutoSend;
  assert.equal(voiceAutoSend, true);

  const session = new VoiceAssistantSession({
    microphoneArbiter: new VoiceMicrophoneArbiter(),
    input: {
      listen: async () => ({ status: "completed", final: "Chibi, qué horas es." }),
      cancel: async () => undefined,
    },
    assistant: {
      subscribe: () => () => undefined,
      startTurn: async (_cid, text) => {
        sentMessages.push(text);
        return { status: "completed", response: "Son las 22:45." };
      },
    },
    synthesizer: { synthesize: async () => ({ kind: "system", text: "" }) },
    player: { play: async () => undefined, stop: async () => undefined },
    onTranscriptReady: (transcript) => {
      if (!voiceAutoSend) {
        draftBoxValue = transcript;
        return "drafted";
      }
      chatExpanded = true;
      return "send";
    },
    shouldSpeakResponse: () => false,
  });

  const ended = new Promise<void>((resolve) => {
    session.subscribe((event) => {
      if (event.type === "transcript" && event.kind === "final") {
        if (event.speaker === "user") emittedUserTranscripts.push(event.text);
        if (event.speaker === "assistant") emittedAssistantTranscripts.push(event.text);
      }
      if (event.type === "ended") resolve();
    });
  });

  await session.start();
  await ended;

  assert.equal(chatExpanded, true);
  assert.deepEqual(sentMessages, ["Chibi, qué horas es."]);
  assert.deepEqual(emittedUserTranscripts, ["Chibi, qué horas es."]);
  assert.deepEqual(emittedAssistantTranscripts, ["Son las 22:45."]);
  assert.equal(draftBoxValue, "", "Chat input box must stay empty when voiceAutoSend is enabled");
});
