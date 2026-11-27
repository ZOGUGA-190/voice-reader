import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractDocument } from '../src/pdf/extract';
import { DocIndex } from '../src/smart/ask';
import { keyPoints } from '../src/smart/keypoints';
import { stem, terms } from '../src/smart/words';
import { buildSentences } from '../src/text/segment';
import { DEFAULT_READING } from '../src/types';

const buf = readFileSync(new URL('./fixtures/two-column.pdf', import.meta.url));
const { doc } = await extractDocument(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, 'x.pdf');
const sentences = buildSentences(doc.blocks, DEFAULT_READING);

describe('words', () => {
  it('stems plurals and tenses together', () => {
    expect(stem('batteries')).toBe(stem('battery'));
    expect(stem('reading')).toBe(stem('read'));
    expect(terms('What does the paper say about Battery life?')).toEqual([stem('battery'), 'life']);
  });
});

describe('ask the document', () => {
  const index = new DocIndex(sentences, doc.blocks);
  it('finds the passage that answers the question', () => {
    const hit = index.search('which phone had the best score?')[0];
    expect(doc.blocks[hit.blocks.find((b) => doc.blocks[b].kind === 'table')!].rows?.[1][0]).toBe('Phone A');
    expect(index.search('what about battery?')[0].text).toContain('Battery life matters');
    expect(index.search('who was involved, FBI?')[0].text).toContain('FBI');
  });
  it('returns nothing for unrelated questions', () => expect(index.search('quantum chromodynamics')).toEqual([]));
});

describe('key points', () => {
  it('keeps every heading and only a share of the body', () => {
    const keep = keyPoints(sentences, doc.blocks, 0.3);
    const headingIds = sentences.filter((s) => doc.blocks[s.blockIndex].kind === 'heading').map((s) => s.id);
    for (const id of headingIds) expect(keep.has(id)).toBe(true);
    const body = sentences.length - headingIds.length;
    expect(keep.size - headingIds.length).toBeLessThan(body * 0.75);
    expect(keep.size).toBeGreaterThan(headingIds.length);
  });
});
