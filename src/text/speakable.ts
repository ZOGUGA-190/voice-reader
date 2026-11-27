/**
 * Rewrites display text into what a person would actually say out loud.
 * The screen keeps the original; only the voice hears this version.
 */

const ABBREVIATIONS: [RegExp, string][] = [
  [/\be\.g\.,?/gi, 'for example,'],
  [/\bi\.e\.,?/gi, 'that is,'],
  [/\betc\./gi, 'et cetera.'],
  [/\bvs\.?(?=\s)/gi, 'versus'],
  [/\bapprox\./gi, 'approximately'],
  [/\bcf\./gi, 'compare'],
  [/\bet al\./gi, 'and colleagues'],
  [/\bFigs?\.\s*(?=\d)/g, 'Figure '],
  [/\bEqs?\.\s*(?=\(?\d)/g, 'Equation '],
  [/\bSec(?:t)?\.\s*(?=\d)/g, 'Section '],
  [/\bCh\.\s*(?=\d)/g, 'Chapter '],
  [/\bpp\.\s*(?=\d)/g, 'pages '],
  [/\bp\.\s*(?=\d)/g, 'page '],
  [/\bNo\.\s*(?=\d)/g, 'number '],
  [/\bDr\.(?=\s)/g, 'Doctor'],
  [/\bMr\.(?=\s)/g, 'Mister'],
  [/\bMrs\.(?=\s)/g, 'Missus'],
  [/\bMs\.(?=\s)/g, 'Miz'],
  [/\bProf\.(?=\s)/g, 'Professor'],
  [/\bSt\.(?=\s[A-Z])/g, 'Saint'],
  [/\bJan\.(?=\s)/g, 'January'],
  [/\bFeb\.(?=\s)/g, 'February'],
  [/\bAug\.(?=\s)/g, 'August'],
  [/\bSept?\.(?=\s)/g, 'September'],
  [/\bOct\.(?=\s)/g, 'October'],
  [/\bNov\.(?=\s)/g, 'November'],
  [/\bDec\.(?=\s)/g, 'December'],
];

const UNITS: Record<string, [string, string]> = {
  km: ['kilometer', 'kilometers'],
  m: ['meter', 'meters'],
  cm: ['centimeter', 'centimeters'],
  mm: ['millimeter', 'millimeters'],
  kg: ['kilogram', 'kilograms'],
  g: ['gram', 'grams'],
  mg: ['milligram', 'milligrams'],
  lb: ['pound', 'pounds'],
  lbs: ['pound', 'pounds'],
  ml: ['milliliter', 'milliliters'],
  mL: ['milliliter', 'milliliters'],
  l: ['liter', 'liters'],
  L: ['liter', 'liters'],
  ms: ['millisecond', 'milliseconds'],
  s: ['second', 'seconds'],
  sec: ['second', 'seconds'],
  min: ['minute', 'minutes'],
  h: ['hour', 'hours'],
  hr: ['hour', 'hours'],
  hrs: ['hour', 'hours'],
  KB: ['kilobyte', 'kilobytes'],
  MB: ['megabyte', 'megabytes'],
  GB: ['gigabyte', 'gigabytes'],
  TB: ['terabyte', 'terabytes'],
  Hz: ['hertz', 'hertz'],
  kHz: ['kilohertz', 'kilohertz'],
  MHz: ['megahertz', 'megahertz'],
  GHz: ['gigahertz', 'gigahertz'],
  W: ['watt', 'watts'],
  kW: ['kilowatt', 'kilowatts'],
  kWh: ['kilowatt hour', 'kilowatt hours'],
  V: ['volt', 'volts'],
  mph: ['mile per hour', 'miles per hour'],
  kph: ['kilometer per hour', 'kilometers per hour'],
  'km/h': ['kilometer per hour', 'kilometers per hour'],
};

const SYMBOLS: [RegExp, string][] = [
  [/°\s?C\b/g, ' degrees Celsius'],
  [/°\s?F\b/g, ' degrees Fahrenheit'],
  [/°/g, ' degrees'],
  [/±/g, ' plus or minus '],
  [/≈|~(?=\s?\d)/g, ' about '],
  [/≤/g, ' less than or equal to '],
  [/≥/g, ' greater than or equal to '],
  [/≠/g, ' not equal to '],
  [/(?<=\d)\s?×\s?(?=\d)/g, ' by '],
  [/×/g, ' times '],
  [/(?<=\s)&(?=\s)/g, 'and'],
  [/→|⇒/g, ' leads to '],
  [/(?<=\d)\s?%/g, ' percent'],
  [/[•▪◦‣●○■□¶§†‡|]/g, ' '],
];

// All-caps words people say as a word rather than letter by letter.
const SAY_AS_WORD = new Set([
  'NASA', 'NATO', 'UNESCO', 'UNICEF', 'AIDS', 'LASER', 'RADAR', 'SCUBA', 'COVID', 'OPEC', 'FIFA',
  'ASAP', 'PIN', 'GIF', 'JPEG', 'SIM', 'RAM', 'ROM', 'LAN', 'WAN', 'NASDAQ', 'ISIS', 'SWAT', 'ZIP',
  'IKEA', 'ISRO', 'SEBI', 'NITI', 'BIOS', 'CAPTCHA', 'WIFI', 'LIDAR', 'SONAR', 'UNIX', 'POSIX',
  // Ordinary words that are capitalized in headings.
  'I', 'A', 'THE', 'AND', 'OR', 'OF', 'TO', 'IN', 'ON', 'FOR', 'WITH', 'NOTE', 'WARNING', 'IMPORTANT',
  'TABLE', 'FIGURE', 'CHAPTER', 'SECTION', 'PART', 'SUMMARY', 'ABSTRACT', 'INTRODUCTION', 'CONCLUSION',
]);

function spellAcronym(word: string): string {
  if (SAY_AS_WORD.has(word)) return word;
  if (word.length > 5) return word; // long all-caps is usually shouting, not an acronym
  const vowels = (word.match(/[AEIOU]/g) ?? []).length;
  const pronounceable = word.length >= 4 && vowels >= 1 && /^[^AEIOU]?[AEIOU]/.test(word) && !/[^AEIOU]{3}/.test(word);
  return pronounceable ? word : word.split('').join(' ');
}

function speakUrl(url: string): string {
  let u = url.replace(/^(https?:\/\/)?(www\.)?/i, '').replace(/[/.,)]+$/, '');
  const [host, ...path] = u.split('/');
  const hostSaid = host.split('.').join(' dot ');
  if (!path.length || path.join('').length === 0) return hostSaid;
  if (path.length > 2 || path.join('/').length > 25) return `${hostSaid} link`;
  return `${hostSaid} slash ${path.join(' slash ')}`.replace(/[-_]/g, ' ');
}

const CITATION_NUMERIC = /\s?\[(?:\d+(?:\s*[-–,]\s*\d+)*)\]/g;
const CITATION_AUTHOR_YEAR =
  /\s?\((?:see\s)?(?:[A-Z][A-Za-z'\-]+(?:\s(?:et al\.|and|&)\s?(?:[A-Z][A-Za-z'\-]+)?)?,?\s(?:19|20)\d{2}[a-z]?(?:,\s?p+\.\s?\d+)?;?\s?)+\)/g;

export function stripCitations(s: string): string {
  return s.replace(CITATION_NUMERIC, '').replace(CITATION_AUTHOR_YEAR, '');
}

export function toSpeech(input: string, opts: { skipCitations: boolean } = { skipCitations: true }): string {
  let s = input;
  if (opts.skipCitations) s = stripCitations(s);

  s = s.replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, (m) => m.replace('@', ' at ').replace(/\./g, ' dot '));
  s = s.replace(/\b(?:https?:\/\/|www\.)\S+/gi, speakUrl);

  for (const [re, rep] of ABBREVIATIONS) s = s.replace(re, rep);

  // Currency: $5.2M → 5.2 million dollars, ₹500 → 500 rupees.
  const money: Record<string, string> = { $: 'dollars', '€': 'euros', '£': 'pounds', '₹': 'rupees', '¥': 'yen' };
  s = s.replace(/([$€£₹¥])\s?(\d[\d,]*(?:\.\d+)?)\s?(k|K|M|m|bn|B|million|billion|thousand|crore|lakh)?\b/g, (_, cur, n, mag) => {
    const magWord = mag
      ? ({ k: 'thousand', K: 'thousand', M: 'million', m: 'million', bn: 'billion', B: 'billion' } as Record<string, string>)[mag] ??
        mag
      : '';
    return `${n}${magWord ? ' ' + magWord : ''} ${money[cur]}`;
  });

  // Number ranges: 10–20 → 10 to 20 (en dash always; hyphen only between short numbers).
  s = s.replace(/(\d)\s?–\s?(?=\d)/g, '$1 to ');
  s = s.replace(/(?<![\d\-\/.])\b(\d{1,4})-(\d{1,4})\b(?![-\/.]\d)/g, '$1 to $2');

  for (const [re, rep] of SYMBOLS) s = s.replace(re, rep);

  // Units after numbers: 5 km → 5 kilometers, 1 kg → 1 kilogram.
  s = s.replace(/(\d+(?:[.,]\d+)?)(\s?)(km\/h|[a-zA-Z]{1,3})\b(?![\w/])/g, (m, n: string, space: string, unit: string) => {
    const u = UNITS[unit];
    if (!u) return m;
    // Single letters are ambiguous ("1990s" is a decade, not seconds) — only expand "5 m", never "5m".
    if (unit.length === 1 && !space) return m;
    return `${n} ${n === '1' ? u[0] : u[1]}`;
  });

  // Acronyms: FBI → F B I, NASA stays NASA.
  s = s.replace(/\b[A-Z]{2,}s?\b/g, (w) => {
    const plural = /[A-Z]s$/.test(w);
    const core = plural ? w.slice(0, -1) : w;
    const spoken = spellAcronym(core);
    return plural ? spoken + "'s" : spoken;
  });

  // Slashes between words read as "or": and/or, he/she.
  s = s.replace(/\band\/or\b/gi, 'and or');
  s = s.replace(/\b([a-z]+)\/([a-z]+)\b/gi, '$1 or $2');
  // Parentheses: keep the words, let the voice pause naturally.
  s = s.replace(/\s*\(\s*/g, ', ').replace(/\s*\)\s*/g, ', ');
  s = s.replace(/\s*\[\s*|\s*\]\s*/g, ' ');

  return s
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
