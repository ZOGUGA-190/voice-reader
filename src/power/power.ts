/**
 * Decides how hard the phone should work. Principles:
 *  - Do the cheap thing first (rules before AI, phone voice before model when battery is low).
 *  - Work in short bursts, then sleep ("race to idle"): synthesize a buffer ahead, stop, refill
 *    only when it runs low. A CPU that is idle most of the time saves far more than a slow one.
 *  - Never redo work: audio is cached, speed changes use playback rate instead of re-synthesis.
 *  - Load big models only when a feature is first used, and unload them when idle.
 */

export type PowerMode = 'auto' | 'quality' | 'balanced' | 'saver';

export interface DeviceInfo {
  webgpu: boolean;
  shaderF16: boolean;
  cores: number;
  memoryGB?: number;
  isIOS: boolean;
  saveData: boolean;
  battery?: { level: number; charging: boolean };
}

export interface VoicePlan {
  engine: 'natural' | 'system';
  device: 'webgpu' | 'wasm';
  dtype: 'fp32' | 'fp16' | 'q8';
  /** Seconds of audio to prepare ahead of the listener. */
  lookaheadSec: number;
  /** Refill only when the prepared buffer drops below this. */
  refillBelowSec: number;
  reason: string;
}

interface BatteryManagerLike extends EventTarget {
  level: number;
  charging: boolean;
}

export async function detectDevice(): Promise<DeviceInfo> {
  const nav = navigator as Navigator & {
    gpu?: { requestAdapter(o?: unknown): Promise<{ features: Set<string> } | null> };
    deviceMemory?: number;
    connection?: { saveData?: boolean };
    getBattery?: () => Promise<BatteryManagerLike>;
  };
  let webgpu = false;
  let shaderF16 = false;
  try {
    // Ask for the low-power GPU: on laptops this avoids waking the discrete GPU.
    const adapter = await nav.gpu?.requestAdapter({ powerPreference: 'low-power' });
    webgpu = !!adapter;
    shaderF16 = !!adapter?.features.has('shader-f16');
  } catch {
    /* no WebGPU */
  }
  const info: DeviceInfo = {
    webgpu,
    shaderF16,
    cores: nav.hardwareConcurrency || 4,
    memoryGB: nav.deviceMemory,
    isIOS: /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1),
    saveData: !!nav.connection?.saveData,
  };
  try {
    const b = await nav.getBattery?.(); // Chrome/Android only; Safari does not expose battery
    if (b) info.battery = { level: b.level, charging: b.charging };
  } catch {
    /* ignore */
  }
  return info;
}

/** Calls back whenever battery level or charging state changes (where the browser allows it). */
export async function watchBattery(cb: (b: { level: number; charging: boolean }) => void): Promise<void> {
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
  try {
    const b = await nav.getBattery?.();
    if (!b) return;
    const fire = () => cb({ level: b.level, charging: b.charging });
    b.addEventListener('levelchange', fire);
    b.addEventListener('chargingchange', fire);
  } catch {
    /* ignore */
  }
}

export function planVoice(mode: PowerMode, d: DeviceInfo, measuredRtf?: number): VoicePlan {
  const lowBattery = !!d.battery && !d.battery.charging && d.battery.level <= 0.15;
  const charging = !!d.battery?.charging;

  if (mode === 'saver') {
    return system('Battery saver: using the phone’s built-in voice (almost no extra battery).');
  }
  if (mode === 'auto' && lowBattery) {
    return system(`Battery at ${Math.round(d.battery!.level * 100)}%: switched to the phone voice to save power.`);
  }
  // If the model can't keep up with real time on this phone, it would stutter and burn battery.
  if (mode === 'auto' && measuredRtf !== undefined && measuredRtf > 1.1) {
    return system('This phone is too slow for the natural voice; using the phone voice instead.');
  }

  // WebGPU finishes faster and idles sooner. On iPhone, keep memory modest (Safari kills heavy tabs).
  const useGpu = d.webgpu && mode !== 'balanced' && (d.shaderF16 || !d.isIOS);
  const device: VoicePlan['device'] = useGpu ? 'webgpu' : 'wasm';
  const dtype: VoicePlan['dtype'] = useGpu ? (d.shaderF16 ? 'fp16' : 'fp32') : 'q8';

  let lookaheadSec = 40;
  if (mode === 'quality' || charging) lookaheadSec = 90; // plugged in: prepare more, survive screen lock longer
  if (mode === 'balanced') lookaheadSec = 25;

  return {
    engine: 'natural',
    device,
    dtype,
    lookaheadSec,
    refillBelowSec: Math.max(8, lookaheadSec / 3),
    reason:
      device === 'webgpu'
        ? `Natural voice, running on the graphics chip (${dtype === 'fp16' ? 'about 165 MB' : 'about 330 MB'} one-time download).`
        : 'Natural voice, running on the processor (compact model, about 90 MB one-time download).',
  };

  function system(reason: string): VoicePlan {
    return { engine: 'system', device: 'wasm', dtype: 'q8', lookaheadSec: 0, refillBelowSec: 0, reason };
  }
}

/** Rolling real-time factor: synthesis time ÷ audio duration. Below 1 means faster than real time. */
export class RtfMeter {
  private samples: number[] = [];
  add(synthMs: number, audioSec: number): void {
    if (audioSec <= 0.2) return;
    this.samples.push(synthMs / 1000 / audioSec);
    if (this.samples.length > 8) this.samples.shift();
  }
  get value(): number | undefined {
    if (this.samples.length < 3) return undefined; // first runs include warm-up; wait for a few
    const s = [...this.samples].sort((a, b) => a - b);
    return s[s.length >> 1];
  }
}
