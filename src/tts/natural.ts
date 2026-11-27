/** Main-thread handle for the Kokoro worker: lazy load, one request at a time, auto-unload when idle. */
import type { VoicePlan } from '../power/power';
import { encodeWav, trimSilence } from './wav';

export const NATURAL_VOICES: { id: string; label: string }[] = [
  { id: 'af_heart', label: 'Heart — warm (US, female)' },
  { id: 'af_bella', label: 'Bella — bright (US, female)' },
  { id: 'af_nicole', label: 'Nicole — soft (US, female)' },
  { id: 'am_michael', label: 'Michael — calm (US, male)' },
  { id: 'am_fenrir', label: 'Fenrir — deep (US, male)' },
  { id: 'bf_emma', label: 'Emma — clear (UK, female)' },
  { id: 'bm_george', label: 'George — steady (UK, male)' },
  { id: 'bm_fable', label: 'Fable — storyteller (UK, male)' },
];

export interface Synthesized {
  blob: Blob;
  durationSec: number;
  synthMs: number;
}

const IDLE_UNLOAD_MS = 4 * 60 * 1000;

export class NaturalVoice {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private readyKey = '';
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: Synthesized) => void; reject: (e: Error) => void; pauseMs: number }>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  onProgress: (loaded: number, total: number) => void = () => {};

  get loaded(): boolean {
    return !!this.ready;
  }

  load(plan: VoicePlan): Promise<void> {
    const key = plan.device + plan.dtype;
    if (this.ready && this.readyKey === key) return this.ready;
    this.readyKey = key;
    const w = this.ensureWorker();
    this.ready = new Promise<void>((resolve, reject) => {
      const onMsg = (ev: MessageEvent) => {
        if (ev.data.type === 'ready') {
          w.removeEventListener('message', onMsg);
          resolve();
        } else if (ev.data.type === 'error' && ev.data.id === undefined) {
          w.removeEventListener('message', onMsg);
          this.ready = null;
          reject(new Error(ev.data.message));
        }
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ type: 'load', device: plan.device, dtype: plan.dtype });
    });
    return this.ready;
  }

  async synth(text: string, voice: string, pauseMs: number): Promise<Synthesized> {
    if (!this.ready) throw new Error('Natural voice not loaded');
    await this.ready;
    this.touch();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, pauseMs });
      this.worker!.postMessage({ type: 'synth', id, text, voice });
    });
  }

  /** Free model memory (e.g. after minutes of no use). It reloads from cache in seconds. */
  unload(): void {
    clearTimeout(this.idleTimer);
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    for (const p of this.pending.values()) p.reject(new Error('unloaded'));
    this.pending.clear();
  }

  private touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.unload(), IDLE_UNLOAD_MS);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./kokoro.worker.ts', import.meta.url), { type: 'module' });
    w.addEventListener('message', (ev: MessageEvent) => {
      const m = ev.data;
      if (m.type === 'progress') this.onProgress(m.loaded, m.total);
      else if (m.type === 'audio') {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        const trimmed = trimSilence(m.samples as Float32Array, m.sampleRate);
        const blob = encodeWav(trimmed, m.sampleRate, p.pauseMs);
        p.resolve({ blob, durationSec: trimmed.length / m.sampleRate + p.pauseMs / 1000, synthMs: m.ms });
      } else if (m.type === 'error' && m.id !== undefined) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        p?.reject(new Error(m.message));
      }
    });
    this.worker = w;
    return w;
  }
}
