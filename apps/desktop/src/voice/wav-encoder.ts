/**
 * Pure 16 kHz mono 16-bit PCM WAV encoder (zero Electron or native dependencies).
 *
 * Used to normalize browser MediaRecorder captures in RAM into standard RIFF/WAV
 * before sending them to local whisper-server.exe or OpenAI-compatible STT endpoints.
 */

export const WHISPER_TARGET_SAMPLE_RATE = 16_000;

/** Linearly resample a mono float32 PCM buffer from `sourceRate` to `targetRate`. */
export function resampleLinearMono(
  samples: Float32Array,
  sourceRate: number,
  targetRate = WHISPER_TARGET_SAMPLE_RATE,
): Float32Array {
  if (samples.length === 0 || sourceRate <= 0 || targetRate <= 0) {
    return new Float32Array(0);
  }
  if (sourceRate === targetRate) {
    return new Float32Array(samples);
  }
  const ratio = sourceRate / targetRate;
  const outputLength = Math.max(1, Math.round(samples.length / ratio));
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const position = i * ratio;
    const low = Math.floor(position);
    const high = Math.min(samples.length - 1, low + 1);
    const fraction = position - low;
    output[i] = samples[low]! * (1 - fraction) + samples[high]! * fraction;
  }
  return output;
}

/** Encode mono float32 PCM samples (range [-1, 1]) into a 16-bit little-endian WAV buffer. */
export function encodePcm16MonoWav(
  samples: Float32Array,
  sampleRate = WHISPER_TARGET_SAMPLE_RATE,
): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = numChannels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(offset, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

export type WavPcmAnalysis = {
  readonly validWav: boolean;
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitsPerSample: number;
  readonly sampleCount: number;
  readonly durationMs: number;
  readonly rms: number;
  readonly peak: number;
  readonly maxFrameRms: number;
  readonly rmsDb: number;
  readonly peakDb: number;
  readonly maxFrameRmsDb: number;
};

function amplitudeToDb(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return -100;
  return Math.max(-100, Math.round(20 * Math.log10(value) * 10) / 10);
}

/**
 * Inspects a RIFF/WAVE PCM buffer and computes exact duration, RMS, peak, and
 * loudest 100 ms frame RMS so main-process logs and silence gating have ground truth.
 */
export function analyzePcm16Wav(wavBytes: Uint8Array): WavPcmAnalysis | null {
  if (wavBytes.byteLength < 44) return null;
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
  if (riff !== "RIFF" || wave !== "WAVE") return null;

  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= wavBytes.byteLength) {
    const chunkId = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    if (chunkId === "fmt " && bodyStart + 16 <= wavBytes.byteLength) {
      audioFormat = view.getUint16(bodyStart, true);
      channels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, Math.max(0, wavBytes.byteLength - bodyStart));
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (audioFormat !== 1 || channels < 1 || sampleRate <= 0 || bitsPerSample !== 16 || dataOffset < 0) {
    return null;
  }

  const totalInt16 = Math.floor(dataSize / 2);
  const sampleCount = Math.floor(totalInt16 / channels);
  const durationMs = Math.round((sampleCount / sampleRate) * 1000);
  if (sampleCount === 0) {
    return {
      validWav: true,
      sampleRate,
      channels,
      bitsPerSample,
      sampleCount: 0,
      durationMs: 0,
      rms: 0,
      peak: 0,
      maxFrameRms: 0,
      rmsDb: -100,
      peakDb: -100,
      maxFrameRmsDb: -100,
    };
  }

  const frameSize = Math.max(1, Math.round(sampleRate * 0.1));
  let sumSq = 0;
  let peak = 0;
  let maxFrameRms = 0;
  let frameSumSq = 0;
  let frameSamples = 0;

  for (let i = 0; i < totalInt16; i += 1) {
    const sample = view.getInt16(dataOffset + i * 2, true) / 32768;
    const abs = Math.abs(sample);
    if (abs > peak) peak = abs;
    const sq = sample * sample;
    sumSq += sq;
    frameSumSq += sq;
    frameSamples += 1;
    if (frameSamples >= frameSize * channels) {
      const frameRms = Math.sqrt(frameSumSq / frameSamples);
      if (frameRms > maxFrameRms) maxFrameRms = frameRms;
      frameSumSq = 0;
      frameSamples = 0;
    }
  }
  if (frameSamples > 0) {
    const frameRms = Math.sqrt(frameSumSq / frameSamples);
    if (frameRms > maxFrameRms) maxFrameRms = frameRms;
  }

  const rms = Math.sqrt(sumSq / totalInt16);
  const round4 = (n: number) => Math.round(n * 10000) / 10000;
  return {
    validWav: true,
    sampleRate,
    channels,
    bitsPerSample,
    sampleCount,
    durationMs,
    rms: round4(rms),
    peak: round4(peak),
    maxFrameRms: round4(maxFrameRms),
    rmsDb: amplitudeToDb(rms),
    peakDb: amplitudeToDb(peak),
    maxFrameRmsDb: amplitudeToDb(maxFrameRms),
  };
}

/**
 * Self-contained browser helper snippet used inside the hidden Electron voice capture window
 * to encode raw mono Float32Array PCM chunks directly to 16 kHz mono 16-bit PCM WAV in memory.
 */
export const inlineBrowserPcmToWav16kJs = `
function encodeFloat32ChunksToWav16k(chunks, sourceRate) {
  let totalLen = 0;
  for (let i = 0; i < chunks.length; i += 1) totalLen += chunks[i].length;
  if (totalLen === 0 || !sourceRate || sourceRate <= 0) return null;
  const mono = new Float32Array(totalLen);
  let pos = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    mono.set(chunks[i], pos);
    pos += chunks[i].length;
  }
  const targetRate = 16000;
  let samples = mono;
  if (sourceRate !== targetRate) {
    const ratio = sourceRate / targetRate;
    const outLen = Math.max(1, Math.round(mono.length / ratio));
    const resampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
      const srcPos = i * ratio;
      const low = Math.floor(srcPos);
      const high = Math.min(mono.length - 1, low + 1);
      const frac = srcPos - low;
      resampled[i] = mono[low] * (1 - frac) + mono[high] * frac;
    }
    samples = resampled;
  }
  const dataSize = samples.length * 2;
  const wavBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wavBuffer);
  const writeStr = (off, str) => { for (let i = 0; i < str.length; i += 1) view.setUint8(off + i, str.charCodeAt(i)); };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true);
    offset += 2;
  }
  return new Uint8Array(wavBuffer);
}
`;

/**
 * Self-contained browser helper snippet used inside the hidden Electron voice capture window
 * to convert a recorded Blob to 16 kHz mono 16-bit PCM WAV strictly in memory (no ffmpeg, no disk).
 */
export const inlineBrowserBlobToWav16kJs = `
async function convertBlobToWav16k(blob) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const targetRate = 16000;
    const channelCount = Math.max(1, decoded.numberOfChannels);
    const frameCount = decoded.length;
    const mono = new Float32Array(frameCount);
    for (let ch = 0; ch < channelCount; ch += 1) {
      const data = decoded.getChannelData(ch);
      for (let i = 0; i < frameCount; i += 1) {
        mono[i] += data[i] / channelCount;
      }
    }
    let samples = mono;
    if (decoded.sampleRate !== targetRate) {
      const ratio = decoded.sampleRate / targetRate;
      const outLen = Math.max(1, Math.round(mono.length / ratio));
      const resampled = new Float32Array(outLen);
      for (let i = 0; i < outLen; i += 1) {
        const pos = i * ratio;
        const low = Math.floor(pos);
        const high = Math.min(mono.length - 1, low + 1);
        const frac = pos - low;
        resampled[i] = mono[low] * (1 - frac) + mono[high] * frac;
      }
      samples = resampled;
    }
    const dataSize = samples.length * 2;
    const wavBuffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(wavBuffer);
    const writeStr = (off, str) => { for (let i = 0; i < str.length; i += 1) view.setUint8(off + i, str.charCodeAt(i)); };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, dataSize, true);
    let offset = 44;
    for (let i = 0; i < samples.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true);
      offset += 2;
    }
    return new Uint8Array(wavBuffer);
  } catch (error) {
    void error;
    return null;
  } finally {
    try { await ctx.close(); } catch (error) { void error; }
  }
}
`;
