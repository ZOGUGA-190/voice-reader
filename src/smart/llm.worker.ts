/// <reference lib="webworker" />
/**
 * Small on-device language model (Qwen2.5 0.5B Instruct, 4-bit). Used only when the listener
 * asks a question or wants a passage explained, never in the background.
 */
import { pipeline, TextStreamer, type TextGenerationPipeline } from '@huggingface/transformers';

const MODEL_ID = 'onnx-community/Qwen2.5-0.5B-Instruct';
// pipeline()'s overloads are too complex for the type checker here; narrow it to what we use.
const makePipeline = pipeline as unknown as (task: 'text-generation', model: string, opts: object) => Promise<TextGenerationPipeline>;

type Msg =
  | { type: 'load'; device: 'webgpu' | 'wasm'; dtype: 'q4' | 'q4f16' }
  | { type: 'ask'; id: number; messages: { role: 'system' | 'user' | 'assistant'; content: string }[]; maxTokens: number };

let gen: TextGenerationPipeline | null = null;
let loading: Promise<TextGenerationPipeline> | null = null;
const post = (m: unknown) => (self as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = async (ev: MessageEvent<Msg>) => {
  const m = ev.data;
  try {
    if (m.type === 'load') {
      const files = new Map<string, { loaded: number; total: number }>();
      loading ??= makePipeline('text-generation', MODEL_ID, {
        device: m.device,
        dtype: m.dtype,
        progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
          if (p.status !== 'progress' || !p.file || !p.total) return;
          files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
          let loaded = 0;
          let total = 0;
          for (const f of files.values()) (loaded += f.loaded), (total += f.total);
          post({ type: 'progress', loaded, total });
        },
      });
      gen = await loading;
      post({ type: 'ready' });
    } else if (m.type === 'ask') {
      if (!gen) throw new Error('model not loaded');
      let text = '';
      const streamer = new TextStreamer(gen.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (piece: string) => {
          text += piece;
          post({ type: 'partial', id: m.id, text });
        },
      });
      // Greedy decoding: deterministic, and no wasted work on sampling.
      await gen(m.messages, { max_new_tokens: m.maxTokens, do_sample: false, streamer });
      post({ type: 'done', id: m.id, text: text.trim() });
    }
  } catch (e) {
    loading = null;
    post({ type: 'error', id: 'id' in m ? m.id : undefined, message: e instanceof Error ? e.message : String(e) });
  }
};
