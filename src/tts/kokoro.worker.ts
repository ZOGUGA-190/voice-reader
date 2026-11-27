/// <reference lib="webworker" />
/**
 * Runs the Kokoro voice model off the main thread so scrolling and the player stay smooth.
 * The model (~90–330 MB depending on precision) downloads once and is cached by the browser.
 */
import { KokoroTTS, type GenerateOptions } from 'kokoro-js';

type Msg =
  | { type: 'load'; device: 'webgpu' | 'wasm'; dtype: 'fp32' | 'fp16' | 'q8' }
  | { type: 'synth'; id: number; text: string; voice: string }
  | { type: 'unload' };

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let tts: KokoroTTS | null = null;
let loading: Promise<KokoroTTS> | null = null;
let loadedKey = '';

const post = (m: unknown, transfer: Transferable[] = []) => (self as DedicatedWorkerGlobalScope).postMessage(m, transfer);

async function load(device: 'webgpu' | 'wasm', dtype: 'fp32' | 'fp16' | 'q8'): Promise<KokoroTTS> {
  const key = device + dtype;
  if (tts && loadedKey === key) return tts;
  if (loading && loadedKey === key) return loading;
  loadedKey = key;
  const files = new Map<string, { loaded: number; total: number }>();
  loading = KokoroTTS.from_pretrained(MODEL_ID, {
    device,
    dtype,
    progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status === 'progress' && p.file && p.total) {
        files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
        let loaded = 0;
        let total = 0;
        for (const f of files.values()) {
          loaded += f.loaded;
          total += f.total;
        }
        post({ type: 'progress', loaded, total });
      }
    },
  });
  try {
    tts = await loading;
  } catch (e) {
    loading = null;
    loadedKey = '';
    throw e;
  }
  return tts;
}

self.onmessage = async (ev: MessageEvent<Msg>) => {
  const m = ev.data;
  try {
    if (m.type === 'load') {
      await load(m.device, m.dtype);
      post({ type: 'ready' });
    } else if (m.type === 'synth') {
      if (!tts) throw new Error('Voice model not loaded');
      const t0 = performance.now();
      const out = await tts.generate(m.text, { voice: m.voice as GenerateOptions['voice'] });
      const samples = out.audio as Float32Array;
      post({ type: 'audio', id: m.id, samples, sampleRate: out.sampling_rate, ms: performance.now() - t0 }, [samples.buffer]);
    } else if (m.type === 'unload') {
      // Free the model's memory; it reloads quickly from the browser cache next time.
      const t = tts as unknown as { model?: { dispose?: () => Promise<void> } } | null;
      await t?.model?.dispose?.();
      tts = null;
      loading = null;
      loadedKey = '';
      post({ type: 'unloaded' });
    }
  } catch (e) {
    post({ type: 'error', id: 'id' in m ? m.id : undefined, message: e instanceof Error ? e.message : String(e) });
  }
};
