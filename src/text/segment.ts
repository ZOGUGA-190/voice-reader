import type { Block, Chapter, ReadingOptions, Sentence } from '../types';
import { toSpeech } from './speakable';

// Words ending in "." that do not end a sentence.
const NO_BREAK =
  /(?:\b(?:e\.g|i\.e|etc|vs|approx|cf|al|fig|figs|eq|eqs|sec|sect|ch|pp|p|no|vol|dr|mr|mrs|ms|prof|st|jr|sr|inc|ltd|co|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|u\.s|u\.k|ph\.d|a\.m|p\.m)|\b[A-Z])\.$/i;

/** Sentence splitter that knows about abbreviations, initials and decimals. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  const re = /[.!?…]+["”’)\]]*(?=\s+["“‘(\[]?[A-Z0-9À-￿])/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    const candidate = text.slice(start, end);
    if (m[0].startsWith('.') && NO_BREAK.test(candidate.replace(/["”’)\]]+$/, ''))) continue;
    out.push(candidate.trim());
    start = end;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/** The voice model works best on chunks under ~250 characters; split long sentences at natural pauses. */
export function chunkForVoice(s: string, max = 250): string[] {
  if (s.length <= max) return [s];
  const parts: string[] = [];
  let rest = s;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf('; '), window.lastIndexOf(': '));
    if (cut < max * 0.4) cut = window.lastIndexOf(', ');
    if (cut < max * 0.4) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    parts.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export function tableSpeech(rows: string[][], mode: ReadingOptions['tables']): string[] {
  const [header, ...body] = rows;
  const cols = header.length;
  const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] ?? '');
  const intro = `Here is a table with ${body.length} ${body.length === 1 ? 'row' : 'rows'} and ${cols} columns: ${list(header)}.`;
  if (mode === 'summary') {
    return [intro + ' Tap the table to hear every row.'];
  }
  return [
    intro,
    ...body.map((r, i) => `Row ${i + 1}. ` + r.map((cell, c) => (header[c] ? `${header[c]}: ${cell}` : cell)).join(', ') + '.'),
  ];
}

export function buildSentences(blocks: Block[], opts: ReadingOptions): Sentence[] {
  const out: Sentence[] = [];
  let id = 0;
  const add = (blockIndex: number, display: string, speech: string, pauseAfterMs: number) => {
    const pieces = chunkForVoice(speech);
    pieces.forEach((p, i) => {
      out.push({
        id: id++,
        blockIndex,
        display: i === 0 ? display : '',
        speech: p,
        pauseAfterMs: i === pieces.length - 1 ? pauseAfterMs : 80,
      });
    });
  };

  blocks.forEach((b, bi) => {
    if (opts.skipReferences && b.skippable) return;
    if (b.kind === 'table' && b.rows) {
      for (const s of tableSpeech(b.rows, opts.tables)) add(bi, s, s, 350);
      return;
    }
    if (b.kind === 'heading') {
      // A heading gets a falling tone (trailing period) and a breath after it.
      const speech = toSpeech(b.text, opts).replace(/[.:]?$/, '.');
      if (out.length) out[out.length - 1].pauseAfterMs = Math.max(out[out.length - 1].pauseAfterMs, 500);
      add(bi, b.text, speech, 650);
      return;
    }
    const sentences = splitSentences(b.text);
    sentences.forEach((s, i) => {
      const last = i === sentences.length - 1;
      const speech = toSpeech(s, opts);
      if (!/[A-Za-z0-9À-￿]/.test(speech)) return;
      add(bi, s, speech, last ? (b.kind === 'list' ? 300 : 380) : 40);
    });
  });
  return out;
}

export function buildChapters(blocks: Block[], outline: { title: string; page: number; level: number }[] = []): Chapter[] {
  if (outline.length) {
    return outline
      .map((o) => {
        const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
        // Prefer the heading block with the same title; else the first block on that page.
        let idx = blocks.findIndex((b) => b.kind === 'heading' && b.page === o.page && norm(b.text) === norm(o.title));
        if (idx < 0) idx = blocks.findIndex((b) => b.page >= o.page);
        return { title: o.title, level: o.level, blockIndex: idx };
      })
      .filter((c) => c.blockIndex >= 0);
  }
  const headings = blocks.map((b, i) => ({ b, i })).filter(({ b }) => b.kind === 'heading');
  const levels = [...new Set(headings.map(({ b }) => b.level ?? 1))].sort((a, b) => a - b).slice(0, 2);
  return headings
    .filter(({ b }) => levels.includes(b.level ?? 1))
    .map(({ b, i }) => ({ title: b.text, blockIndex: i, level: levels.indexOf(b.level ?? 1) + 1 }));
}
