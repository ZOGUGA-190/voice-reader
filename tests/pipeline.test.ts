import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractDocument } from '../src/pdf/extract';
import { buildSentences } from '../src/text/segment';
import { DEFAULT_READING } from '../src/types';

const load = (name: string) => {
  const buf = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

describe('PDF → blocks (two-column paper)', async () => {
  const { doc } = await extractDocument(load('two-column.pdf'), 'two-column.pdf');
  const all = doc.blocks.map((b) => b.text).join('\n');

  it('uses the PDF title', () => expect(doc.title).toBe('Listening to Documents'));

  it('drops running headers, footers and page numbers', () => {
    expect(all).not.toMatch(/Journal of Everyday Testing/);
    expect(all).not.toMatch(/Smith and Rao$/m);
    expect(all).not.toMatch(/Page \d of 3/);
  });

  it('reads the left column before the right one', () => {
    const left = all.indexOf('Our reader removes that noise');
    const right = all.indexOf('This column must be read after');
    expect(left).toBeGreaterThan(-1);
    expect(right).toBeGreaterThan(left);
  });

  it('re-joins words split across lines', () => expect(all).toContain('long documents while commuting'));

  it('keeps each paragraph whole and in reading order', () => {
    expect(doc.blocks.slice(0, 9).map((b) => b.text)).toEqual([
      'Listening to Documents',
      'A. Smith and P. Rao',
      '1 Introduction',
      'People increasingly listen to long documents while commuting. Earlier tools read every page number aloud [3], which is distracting (Smith et al., 2021).',
      'Our reader removes that noise. It runs on a phone at 5 km from any server.',
      'Battery life matters to every listener.',
      'This column must be read after the left column, never interleaved with it.',
      '2 Method',
      'We tested e.g. tables and lists, i.e. the parts that usually sound robotic. The FBI and NASA were not involved.',
    ]);
  });

  it('drops footnote markers', () => expect(all).toContain('Battery life matters to every listener.'));

  it('finds headings and chapters', () => {
    const headings = doc.blocks.filter((b) => b.kind === 'heading').map((b) => b.text);
    expect(headings).toEqual(['Listening to Documents', '1 Introduction', '2 Method', '3 Results', '4 Conclusion', 'References']);
    expect(doc.chapters.map((c) => c.title)).toEqual(headings);
  });

  it('detects the table with its rows', () => {
    const t = doc.blocks.find((b) => b.kind === 'table');
    expect(t?.rows).toEqual([
      ['Device', 'Hours', 'Score'],
      ['Phone A', '12', '4.5'],
      ['Phone B', '9', '3.8'],
      ['Tablet', '15', '4.9'],
    ]);
  });

  it('detects list items and captions', () => {
    expect(doc.blocks.filter((b) => b.kind === 'list').map((b) => b.text)).toEqual(['• Headers were skipped.', '• Columns were read in order.']);
    expect(doc.blocks.some((b) => b.kind === 'caption' && b.text.startsWith('Figure 1'))).toBe(true);
  });

  it('marks the references section as skippable', () => {
    const refs = doc.blocks.filter((b) => b.skippable).map((b) => b.text);
    expect(refs[0]).toBe('References');
    expect(refs.join(' ')).toContain('Reading aloud');
    expect(doc.blocks.find((b) => b.text.startsWith('Listening works'))?.skippable).toBeFalsy();
  });

  it('speaks naturally', () => {
    const speech = buildSentences(doc.blocks, DEFAULT_READING).map((s) => s.speech).join(' ');
    expect(speech).not.toMatch(/\[3\]|et al\., 2021/);
    expect(speech).toContain('5 kilometers');
    expect(speech).toContain('for example,');
    expect(speech).toContain('F B I');
    expect(speech).toContain('NASA');
    expect(speech).toContain('Here is a table with 3 rows and 3 columns: Device, Hours and Score.');
    expect(speech).not.toContain('Reading aloud'); // references skipped
  });
});

describe('scanned PDF', async () => {
  const { doc } = await extractDocument(load('scanned.pdf'), 'scan.pdf');
  it('flags pages with no text layer', () => expect(doc.scannedPages).toEqual([1]));
  it('falls back to the file name for the title', () => expect(doc.title).toBe('scan'));
});
