import { DOWNLINK_SAMPLE_RATE } from "../protocol/audio-frame.js";

/**
 * Generates a short 24 kHz PCM16 LE two-tone chime:
 * - call_start: rising C5 (523.25 Hz) -> G5 (783.99 Hz)
 * - call_end: falling G5 (783.99 Hz) -> C5 (523.25 Hz)
 */
export function generateChimePcm24k(kind: "call_start" | "call_end"): Buffer {
  const freqs = kind === "call_start" ? [523.25, 783.99] : [783.99, 523.25];
  const noteMs = 90;
  const samplesPerNote = Math.floor((DOWNLINK_SAMPLE_RATE * noteMs) / 1000);
  const totalSamples = samplesPerNote * freqs.length;
  const buf = Buffer.alloc(totalSamples * 2);
  const amplitude = 0.22 * 32767;

  let sampleIdx = 0;
  for (const freq of freqs) {
    for (let i = 0; i < samplesPerNote; i++) {
      const t = i / DOWNLINK_SAMPLE_RATE;
      // Smooth Hann-like fade in/out to avoid clicks
      const env = Math.sin((Math.PI * i) / samplesPerNote);
      const val = Math.round(Math.sin(2 * Math.PI * freq * t) * amplitude * env);
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, val)), sampleIdx * 2);
      sampleIdx++;
    }
  }
  return buf;
}
