import assert from "node:assert/strict";
import test from "node:test";

import {
  encodePcm16MonoWav,
  resampleLinearMono,
  WHISPER_TARGET_SAMPLE_RATE,
} from "../../src/voice/wav-encoder.js";

test("encodePcm16MonoWav writes a valid 16 kHz mono 16-bit PCM RIFF/WAVE header and clamped samples", () => {
  const input = new Float32Array([-1.5, -1, 0, 0.5, 1, 1.5]);
  const wav = encodePcm16MonoWav(input, WHISPER_TARGET_SAMPLE_RATE);

  assert.equal(wav.byteLength, 44 + input.length * 2);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(Buffer.from(wav.subarray(0, 4)).toString("ascii"), "RIFF");
  assert.equal(view.getUint32(4, true), 36 + input.length * 2);
  assert.equal(Buffer.from(wav.subarray(8, 12)).toString("ascii"), "WAVE");
  assert.equal(Buffer.from(wav.subarray(12, 16)).toString("ascii"), "fmt ");
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint32(28, true), 32_000);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(Buffer.from(wav.subarray(36, 40)).toString("ascii"), "data");
  assert.equal(view.getUint32(40, true), input.length * 2);

  assert.equal(view.getInt16(44, true), -32768);
  assert.equal(view.getInt16(46, true), -32768);
  assert.equal(view.getInt16(48, true), 0);
  assert.equal(view.getInt16(50, true), Math.round(0.5 * 0x7fff));
  assert.equal(view.getInt16(52, true), 32767);
  assert.equal(view.getInt16(54, true), 32767);
});

test("resampleLinearMono downsamples 48 kHz to 16 kHz cleanly", () => {
  const source = new Float32Array(480);
  for (let i = 0; i < source.length; i += 1) {
    source[i] = i / source.length;
  }
  const resampled = resampleLinearMono(source, 48_000, 16_000);
  assert.equal(resampled.length, 160);
  assert.ok(Math.abs(resampled[0]! - 0) < 1e-6);
  assert.ok(resampled[159]! > 0.98);
});
