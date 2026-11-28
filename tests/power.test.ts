import { describe, expect, it } from 'vitest';
import { planVoice, RtfMeter, type DeviceInfo } from '../src/power/power';

const iphone: DeviceInfo = { webgpu: false, shaderF16: false, cores: 6, isIOS: true, saveData: false };
const gpuPhone: DeviceInfo = { webgpu: true, shaderF16: true, cores: 8, isIOS: false, saveData: false };

describe('planVoice', () => {
  it('uses the compact model on the CPU when there is no GPU', () => {
    expect(planVoice('auto', iphone)).toMatchObject({ engine: 'natural', device: 'wasm', dtype: 'q8' });
  });
  it('uses the GPU in full precision when available (fp16 garbles Kokoro audio)', () => {
    expect(planVoice('auto', gpuPhone)).toMatchObject({ engine: 'natural', device: 'webgpu', dtype: 'fp32' });
  });
  it('never uses the graphics chip on iPhone, even with WebGPU and f16 support', () => {
    expect(planVoice('auto', { ...iphone, webgpu: true, shaderF16: true })).toMatchObject({ device: 'wasm', dtype: 'q8' });
    expect(planVoice('quality', { ...iphone, webgpu: true, shaderF16: true })).toMatchObject({ device: 'wasm', dtype: 'q8' });
  });
  it('never picks half precision on any device', () => {
    for (const d of [iphone, gpuPhone, { ...gpuPhone, shaderF16: false }])
      for (const m of ['auto', 'quality', 'balanced'] as const) expect(planVoice(m, d).dtype).not.toBe('fp16');
  });
  it('balanced mode keeps memory low', () => expect(planVoice('balanced', gpuPhone)).toMatchObject({ device: 'wasm', lookaheadSec: 25 }));
  it('battery saver always uses the phone voice', () => expect(planVoice('saver', gpuPhone).engine).toBe('system'));
  it('auto switches to the phone voice when the battery is low and not charging', () => {
    expect(planVoice('auto', { ...iphone, battery: { level: 0.12, charging: false } }).engine).toBe('system');
    expect(planVoice('auto', { ...iphone, battery: { level: 0.12, charging: true } }).engine).toBe('natural');
  });
  it('prepares more audio while charging', () => {
    expect(planVoice('auto', { ...iphone, battery: { level: 0.5, charging: true } }).lookaheadSec).toBeGreaterThan(planVoice('auto', iphone).lookaheadSec);
  });
  it('falls back to the phone voice when the model is slower than real time', () => {
    expect(planVoice('auto', iphone, { rtf: 1.4 }).engine).toBe('system');
    expect(planVoice('quality', iphone, { rtf: 1.4 }).engine).toBe('natural'); // the user asked for quality explicitly
  });
  it('a prepared document always plays in the natural voice (no live work), except in battery saver', () => {
    expect(planVoice('auto', iphone, { rtf: 3, prepared: true }).engine).toBe('natural');
    expect(planVoice('auto', { ...iphone, battery: { level: 0.05, charging: false } }, { prepared: true }).engine).toBe('natural');
    expect(planVoice('saver', iphone, { prepared: true }).engine).toBe('system');
  });
});

describe('RtfMeter', () => {
  it('skips the warm-up run, then decides after two more', () => {
    const m = new RtfMeter();
    m.add(3000, 1); // slow first run (model warm-up)
    m.add(400, 1);
    expect(m.value).toBeUndefined();
    m.add(500, 1);
    expect(m.value).toBeCloseTo(0.5);
  });
});
