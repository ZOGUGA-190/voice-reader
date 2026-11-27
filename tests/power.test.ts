import { describe, expect, it } from 'vitest';
import { planVoice, RtfMeter, type DeviceInfo } from '../src/power/power';

const iphone: DeviceInfo = { webgpu: false, shaderF16: false, cores: 6, isIOS: true, saveData: false };
const gpuPhone: DeviceInfo = { webgpu: true, shaderF16: true, cores: 8, isIOS: false, saveData: false };

describe('planVoice', () => {
  it('uses the compact model on the CPU when there is no GPU', () => {
    expect(planVoice('auto', iphone)).toMatchObject({ engine: 'natural', device: 'wasm', dtype: 'q8' });
  });
  it('uses the GPU with half precision when available', () => {
    expect(planVoice('auto', gpuPhone)).toMatchObject({ engine: 'natural', device: 'webgpu', dtype: 'fp16' });
  });
  it('avoids the big fp32 model on iPhone GPUs without f16 support (memory)', () => {
    expect(planVoice('auto', { ...iphone, webgpu: true })).toMatchObject({ device: 'wasm', dtype: 'q8' });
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
    expect(planVoice('auto', iphone, 1.4).engine).toBe('system');
    expect(planVoice('quality', iphone, 1.4).engine).toBe('natural'); // the user asked for quality explicitly
  });
});

describe('RtfMeter', () => {
  it('ignores warm-up until it has a few samples, then reports the median', () => {
    const m = new RtfMeter();
    m.add(3000, 1); // slow first run (model warm-up)
    m.add(400, 1);
    expect(m.value).toBeUndefined();
    m.add(500, 1);
    expect(m.value).toBeCloseTo(0.5);
  });
});
