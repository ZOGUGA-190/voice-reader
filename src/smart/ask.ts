/**
 * "Ask the document": BM25 search over short passages. Runs in milliseconds on any phone.
 * Finds where the document answers a question and reads that part back. (An optional
 * on-device language model can later phrase the answer; this stays the cheap first step.)
 */
import type { Block, Sentence } from '../types';
import { terms } from './words';

export interface Passage {
  start: number; // sentence id
  end: number; // inclusive
  text: string;
  score: number;
  /** Blocks the passage covers (so a hit on a table can read its rows). */
  blocks: number[];
}

export class DocIndex {
  private passages: { start: number; end: number; text: string; blocks: number[]; tf: Map<string, number>; len: number }[] = [];
  private df = new Map<string, number>();
  private avgLen = 1;

  constructor(sentences: Sentence[], blocks: Block[] = [], window = 3) {
    const usable = sentences.filter((s) => s.display);
    for (let i = 0; i < usable.length; i += 2) {
      const group = usable.slice(i, i + window);
      const text = group.map((s) => s.display).join(' ');
      const blockIds = [...new Set(group.map((s) => s.blockIndex))];
      // Tables are spoken as a summary, but searched by every cell.
      const extra = blockIds.map((b) => (blocks[b]?.kind === 'table' ? blocks[b].text : '')).join(' ');
      const t = terms(text + ' ' + extra);
      const tf = new Map<string, number>();
      for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1);
      this.passages.push({ start: group[0].id, end: group[group.length - 1].id, text, blocks: blockIds, tf, len: t.length });
    }
    for (const p of this.passages) for (const w of p.tf.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
    this.avgLen = this.passages.reduce((n, p) => n + p.len, 0) / (this.passages.length || 1) || 1;
  }

  search(question: string, k = 3): Passage[] {
    const q = [...new Set(terms(question))];
    if (!q.length) return [];
    const N = this.passages.length;
    const k1 = 1.4;
    const b = 0.75;
    const scored = this.passages.map((p) => {
      let score = 0;
      for (const w of q) {
        const f = p.tf.get(w);
        if (!f) continue;
        const df = this.df.get(w) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        score += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * p.len) / this.avgLen));
      }
      return { start: p.start, end: p.end, text: p.text, blocks: p.blocks, score };
    });
    return scored
      .filter((p) => p.score > 0)
      .sort((a, b) => b.score - a.score)
      .filter((p, i, arr) => !arr.slice(0, i).some((o) => p.start <= o.end && p.end >= o.start)) // no overlaps
      .slice(0, k);
  }
}
