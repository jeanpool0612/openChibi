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
