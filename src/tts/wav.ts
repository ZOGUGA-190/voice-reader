/** Encodes mono float samples as a 16-bit WAV (half the size of float, plenty for speech). */
export function encodeWav(samples: Float32Array, sampleRate: number, silenceAfterMs = 0): Blob {
  const pad = Math.round((sampleRate * silenceAfterMs) / 1000);
  const n = samples.length + pad;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 2, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

/** Trims near-silent samples from both ends so our own pauses control the rhythm. */
export function trimSilence(samples: Float32Array, sampleRate: number, threshold = 0.004): Float32Array {
  const keep = Math.round(sampleRate * 0.03); // leave 30 ms so words don't clip
  let a = 0;
  let b = samples.length - 1;
  while (a < b && Math.abs(samples[a]) < threshold) a++;
  while (b > a && Math.abs(samples[b]) < threshold) b--;
  return samples.subarray(Math.max(0, a - keep), Math.min(samples.length, b + 1 + keep));
}

export const wavDurationSec = (blob: Blob, sampleRate: number) => (blob.size - 44) / 2 / sampleRate;
