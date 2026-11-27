/**
 * Optional "smart answers": a small language model on the phone that turns the passages found by
 * the instant search into a short spoken answer, or explains a passage in plain words.
 * Battery rules: opt-in, loaded on first use, sees only a few short passages (small prompts are
 * fast), answers are capped at a few sentences and cached, and the model unloads when idle.
 */
import type { DeviceInfo } from '../power/power';
import { hashText } from '../store/db';

export interface Excerpt {
  page: number;
  text: string;
}

const IDLE_UNLOAD_MS = 2 * 60 * 1000;
const SYSTEM =
  'You answer questions about a document using only the excerpts provided. Reply in one to three short, plain sentences that sound natural when read aloud. No lists, no markdown. If the excerpts do not contain the answer, say: "I could not find that in the document."';

export class SmartBrain {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private nextId = 1;
  private cache = new Map<string, string>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  onProgress: (loaded: number, total: number) => void = () => {};

  constructor(private device: DeviceInfo) {}

  get loaded(): boolean {
    return !!this.ready;
  }

  load(): Promise<void> {
    if (this.ready) return this.ready;
    const w = this.ensureWorker();
    const useGpu = this.device.webgpu && this.device.shaderF16;
    this.ready = new Promise<void>((resolve, reject) => {
      const onMsg = (ev: MessageEvent) => {
        if (ev.data.type === 'ready') (w.removeEventListener('message', onMsg), resolve());
        else if (ev.data.type === 'error' && ev.data.id === undefined) {
          w.removeEventListener('message', onMsg);
          this.ready = null;
          reject(new Error(ev.data.message));
        }
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ type: 'load', device: useGpu ? 'webgpu' : 'wasm', dtype: useGpu ? 'q4f16' : 'q4' });
    });
    return this.ready;
  }

  answer(question: string, excerpts: Excerpt[], onPartial?: (t: string) => void): Promise<string> {
    const context = excerpts.map((e, i) => `[${i + 1}] (page ${e.page}) ${e.text.slice(0, 700)}`).join('\n\n');
    return this.run(
      [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `Excerpts:\n${context}\n\nQuestion: ${question}` },
      ],
      90,
      onPartial,
    );
  }

  explain(passage: string, onPartial?: (t: string) => void): Promise<string> {
    return this.run(
      [
        { role: 'system', content: 'You explain text in simple, everyday words for someone listening, in two or three short sentences. No lists, no markdown.' },
        { role: 'user', content: `Explain this simply:\n${passage.slice(0, 1200)}` },
      ],
      110,
      onPartial,
    );
  }

  unload(): void {
    clearTimeout(this.idleTimer);
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
  }

  private async run(messages: { role: 'system' | 'user'; content: string }[], maxTokens: number, onPartial?: (t: string) => void): Promise<string> {
    const key = hashText(JSON.stringify(messages));
    const hit = this.cache.get(key);
    if (hit) return hit; // asking again costs nothing
    await this.load();
    clearTimeout(this.idleTimer);
    const w = this.worker!;
    const id = this.nextId++;
    const text = await new Promise<string>((resolve, reject) => {
      const onMsg = (ev: MessageEvent) => {
        const m = ev.data;
        if (m.id !== id) return;
        if (m.type === 'partial') onPartial?.(m.text);
        else if (m.type === 'done') (w.removeEventListener('message', onMsg), resolve(m.text));
        else if (m.type === 'error') (w.removeEventListener('message', onMsg), reject(new Error(m.message)));
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ type: 'ask', id, messages, maxTokens });
    });
    this.idleTimer = setTimeout(() => this.unload(), IDLE_UNLOAD_MS);
    const clean = text.replace(/[*#_`]/g, '').replace(/\s+/g, ' ').trim();
    this.cache.set(key, clean);
    return clean;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL('./llm.worker.ts', import.meta.url), { type: 'module' });
    this.worker.addEventListener('message', (ev) => ev.data.type === 'progress' && this.onProgress(ev.data.loaded, ev.data.total));
    return this.worker;
  }
}
