/**
 * Pure audio silence gate and Whisper hallucination filter.
 *
 * Prevents empty/silent recordings and known whisper.cpp subtitle hallucinations
 * (such as "[Silencio de la cámara]", "[Música]", or "Gracias por ver el vídeo")
 * from being injected into Chibi's chat as if the user had spoken them.
 */

export const VOICE_NO_SPEECH_MESSAGE = "No te he oído bien.";

export type VoiceAudioSilenceMetrics = {
  readonly durationMs?: number;
  readonly rms?: number;
  readonly peak?: number;
  readonly maxFrameRms?: number;
};

export type SilenceCheckResult = {
  readonly silent: boolean;
  readonly reason?: "too-short" | "low-peak" | "low-frame-rms";
};

export type TranscriptFilterResult = {
  readonly text: string;
  readonly discarded: boolean;
  readonly reason?: string;
};

export const VOICE_MIN_SPEECH_DURATION_MS = 200;
export const VOICE_SILENCE_PEAK_THRESHOLD = 0.01;
export const VOICE_SILENCE_FRAME_RMS_THRESHOLD = 0.004;

/**
 * Decides whether a captured clip is effectively silent or too short to contain speech.
 * Uses both peak amplitude and loudest 100 ms frame RMS so short words followed by
 * trailing silence ("Hola" + 1.5 s VAD pause) are preserved while muted/empty mics
 * are rejected before calling whisper.cpp.
 */
export function isNearSilentAudio(metrics: VoiceAudioSilenceMetrics | null | undefined): SilenceCheckResult {
  if (!metrics) return { silent: false };
  if (typeof metrics.durationMs === "number" && Number.isFinite(metrics.durationMs) && metrics.durationMs < VOICE_MIN_SPEECH_DURATION_MS) {
    return { silent: true, reason: "too-short" };
  }
  if (typeof metrics.peak === "number" && Number.isFinite(metrics.peak) && metrics.peak < VOICE_SILENCE_PEAK_THRESHOLD) {
    return { silent: true, reason: "low-peak" };
  }
  if (typeof metrics.maxFrameRms === "number" && Number.isFinite(metrics.maxFrameRms) && metrics.maxFrameRms < VOICE_SILENCE_FRAME_RMS_THRESHOLD) {
    return { silent: true, reason: "low-frame-rms" };
  }
  return { silent: false };
}

/** Exact normalized phrases commonly hallucinated by Whisper on silence/noise. */
const HALLUCINATION_PHRASES = new Set<string>([
  // Spanish YouTube / subtitle / silence hallucinations
  "gracias por ver",
  "gracias por ver el video",
  "gracias por ver este video",
  "muchas gracias por ver",
  "muchas gracias por ver el video",
  "muchas gracias por ver este video",
  "gracias por verlo",
  "gracias por mirar",
  "gracias por mirar el video",
  "gracias por escuchar",
  "gracias por escucharme",
  "gracias por su atencion",
  "gracias por tu atencion",
  "suscribete",
  "suscribete al canal",
  "suscribete a mi canal",
  "suscribanse",
  "suscribanse al canal",
  "no olvides suscribirte",
  "dale like y suscribete",
  "activa la campanita",
  "nos vemos en el proximo video",
  "hasta el proximo video",
  "subtitulos realizados por",
  "subtitulos por la comunidad de amara",
  "subtitulos por la comunidad de amara org",
  "subtitulos en espanol",
  "subtitulado por",
  "traduccion y subtitulos",
  "amara org",
  "silencio",
  "silencio de la camara",
  "musica",
  "musica de fondo",
  "aplausos",
  "risas",
  "sonido ambiente",
  "fin de la grabacion",
  // English YouTube / subtitle / silence hallucinations
  "thank you for watching",
  "thanks for watching",
  "thank you for watching this video",
  "thanks for watching this video",
  "thank you so much for watching",
  "thanks for listening",
  "thank you for listening",
  "please subscribe",
  "subscribe to my channel",
  "like and subscribe",
  "dont forget to subscribe",
  "subtitles by",
  "captions by",
  "transcribed by",
  "mbc news",
  "blank audio",
  "no speech",
  "silence",
  "music",
  "applause",
  "laughter",
]);

const HALLUCINATION_PREFIXES = [
  "subtitulos realizados por ",
  "subtitulos por ",
  "subtitulado por ",
  "subtitles by ",
  "captions by ",
  "transcribed by ",
  "gracias por ver el video",
  "gracias por ver este video",
  "thank you for watching",
  "thanks for watching",
] as const;

const PURE_NON_SPEECH_PATTERN = /^(?:[\s.,;:!?¿¡…—–\-_♪♫*]*(\[[^\]]{1,120}\]|\([^)]{1,120}\)|♪[^♪]{0,120}♪|♫[^♫]{0,120}♫|\*[^*]{1,80}\*)[\s.,;:!?¿¡…—–\-_♪♫*]*)+$/;
const PURE_PUNCTUATION_PATTERN = /^[\s.,;:!?¿¡…—–\-_♪♫*`'"~^|\\/<>]+$/;
const LEADING_TRAILING_BRACKET_TAG = /^\s*(?:\[[^\]]{1,80}\]\s*)+|\s*(?:\[[^\]]{1,80}\]\s*)+$/g;

function normalizeForHallucinationMatch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[¿¡.,;:!?…—–\-_"'`~♪♫*[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Cleans and validates a raw STT transcript. Returns `discarded: true` and `text: ""`
 * when the text is empty, purely bracketed/non-speech annotations, or a known
 * Whisper hallucination phrase.
 */
export function filterWhisperTranscript(rawText: string): TranscriptFilterResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { text: "", discarded: true, reason: "empty" };
  }
  if (PURE_PUNCTUATION_PATTERN.test(trimmed)) {
    return { text: "", discarded: true, reason: "punctuation-only" };
  }
  if (PURE_NON_SPEECH_PATTERN.test(trimmed)) {
    return { text: "", discarded: true, reason: "bracketed-non-speech" };
  }

  // Strip stray leading/trailing [tag] markers if Whisper attached one around silence.
  const stripped = trimmed.replace(LEADING_TRAILING_BRACKET_TAG, "").trim();
  if (!stripped || PURE_PUNCTUATION_PATTERN.test(stripped) || PURE_NON_SPEECH_PATTERN.test(stripped)) {
    return { text: "", discarded: true, reason: "bracketed-non-speech" };
  }

  const normalized = normalizeForHallucinationMatch(stripped);
  if (!normalized) {
    return { text: "", discarded: true, reason: "empty-normalized" };
  }
  if (HALLUCINATION_PHRASES.has(normalized)) {
    return { text: "", discarded: true, reason: "hallucination-phrase" };
  }
  if (HALLUCINATION_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return { text: "", discarded: true, reason: "hallucination-prefix" };
  }
  if (normalized.includes("amara org")) {
    return { text: "", discarded: true, reason: "hallucination-amara" };
  }

  return { text: stripped, discarded: false };
}
