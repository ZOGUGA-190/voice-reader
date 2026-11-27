import { describe, expect, it } from 'vitest';
import { encodeWav, trimSilence, wavDurationSec } from '../src/tts/wav';

describe('wav', () => {
  it('encodes samples plus the requested pause', async () => {
    const blob = encodeWav(new Float32Array(24000).fill(0.5), 24000, 500);
    expect(blob.size).toBe(44 + (24000 + 12000) * 2);
    expect(wavDurationSec(blob, 24000)).toBeCloseTo(1.5);
    const v = new DataView(await blob.arrayBuffer());
    expect(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3))).toBe('RIFF');
    expect(v.getInt16(44, true)).toBe(Math.trunc(0.5 * 0x7fff)); // first sample
  });
  it('trims leading and trailing silence but keeps a small margin', () => {
    const s = new Float32Array(24000);
    s.fill(0.3, 10000, 14000);
    const t = trimSilence(s, 24000);
    expect(t.length).toBe(4000 + 2 * 720);
  });
});
