import assert from "node:assert/strict";
import test from "node:test";

import {
  checkDiskSpaceForWhisper,
  estimateWhisperInstallMb,
  selectWhisperReleaseAsset,
  type WhisperReleaseAsset,
} from "../../src/voice/local-whisper-contract.js";
import { createDefaultState } from "../../src/state/state-normalization.js";
import { validatePreferencePatch } from "../../src/state/preference-patch.js";
import { VoiceAssistantSession } from "../../src/voice/voice-assistant-session.js";
import { VoiceAssistantHostController } from "../../src/voice/voice-assistant-host-core.js";
import { VoiceMicrophoneArbiter } from "../../src/voice/voice-microphone-arbiter.js";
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
