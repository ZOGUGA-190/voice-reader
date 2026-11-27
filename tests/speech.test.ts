import { describe, expect, it } from 'vitest';
import { toSpeech } from '../src/text/speakable';
import { chunkForVoice, splitSentences, tableSpeech } from '../src/text/segment';

describe('toSpeech', () => {
  const cases: [string, string][] = [
    ['It weighs 5 kg and is 1 km away.', 'It weighs 5 kilograms and is 1 kilometer away.'],
    ['Music of the 1990s.', 'Music of the 1990s.'],
    ['Read pages 10-20 by 2020-01-15.', 'Read pages 10 to 20 by 2020-01-15.'],
    ['Growth was 12% in 2021–2022.', 'Growth was 12 percent in 2021 to 2022.'],
    ['It costs $5.2M or ₹500.', 'It costs 5.2 million dollars or 500 rupees.'],
    ['The FBI met NASA and the CEOs.', "The F B I met NASA and the C E O's."],
    ['Visit https://www.example.com today.', 'Visit example dot com today.'],
    ['Email me at jo@site.org now.', 'Email me at jo at site dot org now.'],
    ['Use e.g. apples, i.e. fruit.', 'Use for example, apples, that is, fruit.'],
    ['Shown in Fig. 3 (left).', 'Shown in Figure 3, left.'],
    ['As shown [1, 2] before (Smith et al., 2020).', 'As shown before.'],
    ['Water boils at 100 °C ± 1.', 'Water boils at 100 degrees Celsius plus or minus 1.'],
    ['A 3 × 4 grid', 'A 3 by 4 grid'],
    ['Dr. Rao and/or Mr. Lee', 'Doctor Rao and or Mister Lee'],
  ];
  it.each(cases)('%s', (input, expected) => expect(toSpeech(input)).toBe(expected));

  it('keeps citations when asked', () => expect(toSpeech('Shown [4] here.', { skipCitations: false })).toBe('Shown 4 here.'));
});

describe('splitSentences', () => {
  it('does not split on abbreviations, initials or decimals', () => {
    expect(splitSentences('Dr. A. Smith paid $3.50 for it, e.g. lunch. Then he left! Did he? Yes.')).toEqual([
      'Dr. A. Smith paid $3.50 for it, e.g. lunch.',
      'Then he left!',
      'Did he?',
      'Yes.',
    ]);
  });
  it('handles closing quotes', () => expect(splitSentences('He said "stop." Then went.')).toEqual(['He said "stop."', 'Then went.']));
});

describe('chunkForVoice', () => {
  it('splits long sentences at commas and keeps every word', () => {
    const long = Array.from({ length: 30 }, (_, i) => `clause number ${i}`).join(', ') + '.';
    const parts = chunkForVoice(long, 100);
    expect(parts.every((p) => p.length <= 100)).toBe(true);
    expect(parts.join(' ')).toBe(long);
  });
});

describe('tableSpeech', () => {
  const rows = [['Name', 'Age'], ['Asha', '31'], ['Ben', '40']];
  it('summarises by default', () => expect(tableSpeech(rows, 'summary')).toEqual(['Here is a table with 2 rows and 2 columns: Name and Age. Tap the table to hear every row.']));
  it('reads rows with their column names', () =>
    expect(tableSpeech(rows, 'full').slice(1)).toEqual(['Row 1. Name: Asha, Age: 31.', 'Row 2. Name: Ben, Age: 40.']));
});
