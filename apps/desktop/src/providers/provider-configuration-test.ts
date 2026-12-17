import type { ProviderProfile } from "./provider-contract.js";
import {
  createProviderOperationSnapshot,
  HostProviderService,
  type HostProviderOperations,
} from "./provider-service.js";
import { ProviderTransport } from "./provider-transport.js";
import { TextModelClient } from "./text-model-client.js";
import type { ProviderTranscriptionTestSession } from "./provider-configuration-test-session.js";

const previewText = "This is an OpenPets provider configuration test.";
const TEXT_TEST_TIMEOUT_MS = 180_000;
const HEALTH_PROBE_TIMEOUT_MS = 5_000;

export type ProviderTranscriptionAudio = {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
};

export type ProviderTranscriptionTestStart = {
  readonly session: ProviderTranscriptionTestSession;
};

export type ProviderConfigurationTestResult =
  | { readonly kind: "text"; readonly detail: string }
  | { readonly kind: "stt"; readonly detail: string }
  | { readonly kind: "tts"; readonly bytes: Uint8Array; readonly mimeType: "audio/mpeg" }
  | { readonly kind: "realtime"; readonly detail: string }
  | { readonly kind: "system-tts" };

export async function testProviderConfiguration(
  profile: ProviderProfile,
  credential: string | undefined,
  signal?: AbortSignal,
): Promise<ProviderConfigurationTestResult> {
  const service = new HostProviderService({ get: async () => undefined } as never, { timeoutMs: 20_000 });

  if (profile.adapter === "system-tts") {
    return { kind: "system-tts" };
  }

  if (profile.adapter === "openai-compatible-text" || profile.adapter === "anthropic-text") {
    if (profile.adapter === "openai-compatible-text") {
      await probeLocalServerHealthIfApplicable(profile.baseUrl, signal);
    }
    const textService = new HostProviderService({ get: async () => undefined } as never, { timeoutMs: TEXT_TEST_TIMEOUT_MS });
    // For OpenAI-compatible text tests, use reasoningEffort="none" when configured
    // so slow local reasoning models (like Strata) answer the connectivity probe quickly.
    const testProfile: ProviderProfile = profile.adapter === "openai-compatible-text" && profile.reasoningEffort !== undefined
      ? Object.freeze({ ...profile, reasoningEffort: "none" })
      : profile;
    const operation = createProviderOperationSnapshot(testProfile, "text", credential);
    const provider = operationFacade(textService, operation);
    const response = await new TextModelClient(provider, { timeoutMs: TEXT_TEST_TIMEOUT_MS }).generate({
      messages: [{ role: "user", content: "Reply with the single word connected." }],
      tools: [],
    }, signal ?? new AbortController().signal);
    const detail = response.type === "text" ? response.text : "Provider returned a tool request.";
    return { kind: "text", detail: detail.slice(0, 240) };
  }

  if (profile.adapter === "openai-realtime") {
    const operation = createProviderOperationSnapshot(profile, "realtime", credential);
    await service.json(operation, "/realtime/sessions", { model: operation.profile.model }, signal);
    return { kind: "realtime", detail: "Realtime session configuration accepted." };
  }

  if (profile.adapter === "openai-compatible-transcription" || profile.adapter === "elevenlabs-transcription") {
    throw new Error("Transcription tests must use a host capture session.");
  }

  const operation = createProviderOperationSnapshot(profile, "tts", credential);
  const speech = await service.synthesize(operation, previewText, {}, signal);
  if (!speech) {
    throw new Error("The selected provider did not return speech audio.");
  }
  return { kind: "tts", bytes: speech.bytes, mimeType: speech.mimeType };
}

export async function transcribeProviderConfigurationAudio(
  profile: ProviderProfile,
  credential: string | undefined,
  audio: ProviderTranscriptionAudio,
  signal?: AbortSignal,
): Promise<ProviderConfigurationTestResult> {
  if (audio.bytes.byteLength === 0) throw new Error("Provider transcription audio is empty.");
  const service = new HostProviderService({ get: async () => undefined } as never, { timeoutMs: 20_000 });
  const operation = createProviderOperationSnapshot(profile, "stt", credential);
  const transcript = await service.transcribe(operation, audio.bytes, audio.mimeType, signal);
  return { kind: "stt", detail: transcript || "Transcription completed (no speech detected)." };
}

export async function beginProviderTranscriptionTest(
  profile: ProviderProfile,
  credential: string | undefined,
): Promise<ProviderTranscriptionTestStart> {
  const { startProviderTranscriptionTest } = await import("./provider-configuration-test-session.js");
  const operation = createProviderOperationSnapshot(profile, "stt", credential);
  const service = new HostProviderService({ get: async () => undefined } as never, { timeoutMs: 20_000 });
  const session = startProviderTranscriptionTest((capture, signal) =>
    service.transcribe(operation, capture.bytes, capture.mimeType, signal));
  return { session };
}

function operationFacade(
  service: HostProviderService,
  operation: ReturnType<typeof createProviderOperationSnapshot>,
): HostProviderOperations {
  return {
    snapshot: async () => operation,
    json: service.json.bind(service),
    binary: service.binary.bind(service),
    stream: service.stream.bind(service),
    transcribe: service.transcribe.bind(service),
    synthesize: service.synthesize.bind(service),
    negotiateRealtime: service.negotiateRealtime.bind(service),
  };
}

/**
 * Fast pre-check against `<origin>/health` for local/LAN HTTP servers (like Strata)
 * so an offline server fails in <=5s with a helpful message instead of waiting 3 minutes.
 * Servers without `/health` (404/405) proceed normally to the `/chat/completions` check.
 */
async function probeLocalServerHealthIfApplicable(baseUrl: string, signal?: AbortSignal): Promise<void> {
  let parsed: URL;
  try { parsed = new URL(baseUrl); } catch { return; }
  if (parsed.protocol !== "http:") return;
  const healthUrl = `${parsed.origin}/health`;
  const transport = new ProviderTransport(fetch, HEALTH_PROBE_TIMEOUT_MS);
  try {
    const lease = await transport.request(healthUrl, { method: "GET" }, signal);
    try {
      if (lease.response.status >= 500) {
        throw new Error(`El servidor respondió con error ${lease.response.status} en ${healthUrl}.`);
      }
    } finally {
      await lease.release();
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
    if (code === "provider.cancelled") throw error;
    if (error instanceof Error && error.message.startsWith("El servidor respondió")) throw error;
    throw new Error(`No se pudo conectar con el servidor en ${healthUrl}. Comprueba que esté encendido y accesible en tu red.`);
  }
}
