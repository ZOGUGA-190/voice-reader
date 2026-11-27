/**
 * "Key points" listening mode, computed instantly with no AI model:
 * scores each sentence by how central its words are to its section (TF-IDF),
 * plus small bonuses for opening sentences and signal phrases, then keeps the top share.
 */
import type { Block, Sentence } from '../types';
import { terms } from './words';

const SIGNALS = /\b(in summary|in conclusion|we (show|find|found|propose|present)|results? (show|indicate|suggest)|importantly|the main|key|overall|significant(ly)?|therefore|must|should|recommend)\b/i;

export function keyPoints(sentences: Sentence[], blocks: Block[], share = 0.3): Set<number> {
  // Group sentences into sections by heading.
  const sections: Sentence[][] = [];
  let cur: Sentence[] = [];
  for (const s of sentences) {
    if (blocks[s.blockIndex]?.kind === 'heading') {
      if (cur.length) sections.push(cur);
      cur = [];
      continue;
    }
    cur.push(s);
  }
  if (cur.length) sections.push(cur);

  const df = new Map<string, number>();
  const sentTerms = new Map<number, string[]>();
  for (const s of sentences) {
    const t = terms(s.display || s.speech);
    sentTerms.set(s.id, t);
    for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  }
  const N = sentences.length || 1;
  const idf = (w: string) => Math.log(1 + N / (df.get(w) ?? 1));

  const keep = new Set<number>();
  // Headings are always kept so the listener knows where they are.
  for (const s of sentences) if (blocks[s.blockIndex]?.kind === 'heading') keep.add(s.id);

  for (const sec of sections) {
    const centroid = new Map<string, number>();
    for (const s of sec) for (const w of sentTerms.get(s.id)!) centroid.set(w, (centroid.get(w) ?? 0) + idf(w));
    const scored = sec.map((s, i) => {
      const t = sentTerms.get(s.id)!;
      const uniq = new Set(t);
      let score = 0;
      for (const w of uniq) score += (centroid.get(w) ?? 0) * idf(w);
      score /= Math.sqrt(uniq.size + 4); // favour dense sentences, not just long ones
      const firstInBlock = i === 0 || sec[i - 1].blockIndex !== s.blockIndex;
      if (firstInBlock) score *= 1.35;
      if (SIGNALS.test(s.display)) score *= 1.3;
      if (uniq.size < 4) score *= 0.5;
      const kind = blocks[s.blockIndex]?.kind;
      if (kind === 'table') score *= 1.2; // the table summary line is informative
      return { s, score };
    });
    const n = Math.max(1, Math.round(sec.length * share));
    scored
      .sort((a, b) => b.score - a.score)
      .slice(0, n)
      .forEach(({ s }) => keep.add(s.id));
  }
  return keep;
}
