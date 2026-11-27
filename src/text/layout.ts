/**
 * Turns positioned PDF text into reading-order blocks — with plain geometry rules,
 * no AI model. This is the "cheap brain": it handles the bulk of what makes PDF
 * reading sound robotic (headers/footers, page numbers, columns, split words,
 * footnote markers, tables) at near-zero battery cost.
 */
import type { Block, RawItem, RawPage } from '../types';

interface Fragment {
  text: string;
  x0: number;
  x1: number;
  y: number;
  fs: number;
  bold: boolean;
  page: number;
  lineId: number;
  zone: 'top' | 'bottom' | null;
  col: 'L' | 'R' | 'F' | 'S';
}

type Unit =
  | { type: 'frag'; f: Fragment }
  | { type: 'row'; cells: Fragment[] };

const MARGIN_ZONE = 0.09; // top/bottom 9% of the page may hold running headers/footers
const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function cleanInline(s: string): string {
  return s
    .normalize('NFKC') // ligatures (ﬁ → fi), full-width forms, etc.
    .replace(/[­​-‍﻿]/g, '')
    .replace(/\s+/g, ' ');
}

// ---------- Phase A: items → lines → fragments ----------

let lineCounter = 0;

function pageFragments(p: RawPage): Fragment[] {
  const items = p.items
    .map((it) => ({ ...it, str: cleanInline(it.str) }))
    .filter((it) => it.str.trim() !== '' && it.fontSize > 0);
  items.sort((a, b) => b.y - a.y || a.x - b.x);

  // Cluster into lines by baseline. Small raised items (superscripts) join the line below them.
  const lines: { y: number; fs: number; items: RawItem[] }[] = [];
  for (const it of items) {
    let target: (typeof lines)[number] | undefined;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 4; i--) {
      const ln = lines[i];
      // Superscripts (small and raised) sit higher than the baseline; everything else must be level.
      const raisedSmall =
        (it.fontSize < ln.fs * 0.75 && it.y > ln.y && it.y - ln.y <= ln.fs * 0.75) ||
        (ln.fs < it.fontSize * 0.75 && ln.y > it.y && ln.y - it.y <= it.fontSize * 0.75);
      if (raisedSmall || Math.abs(ln.y - it.y) <= Math.min(ln.fs, it.fontSize) * 0.45) {
        target = ln;
        break;
      }
    }
    if (target) {
      target.items.push(it);
      if (it.fontSize > target.fs) {
        target.fs = it.fontSize;
        target.y = it.y;
      }
    } else {
      lines.push({ y: it.y, fs: it.fontSize, items: [it] });
    }
  }

  const out: Fragment[] = [];
  for (const ln of lines) {
    ln.items.sort((a, b) => a.x - b.x);
    // Drop footnote/reference markers: tiny, raised digits or symbols glued to words.
    const kept = ln.items.filter(
      (it) => !(it.fontSize < ln.fs * 0.8 && it.y > ln.y + ln.fs * 0.15 && /^[\d*†‡§,\s]+$/.test(it.str)),
    );
    const lineId = lineCounter++;
    let cur: Fragment | null = null;
    for (const it of kept) {
      const gap = cur ? it.x - cur.x1 : 0;
      // A big gap (or text that runs backwards) starts a new fragment: column gutter or table cell.
      if (cur && (gap > ln.fs * 1.0 || gap < -ln.fs)) {
        out.push(cur);
        cur = null;
      }
      if (!cur) {
        cur = {
          text: it.str,
          x0: it.x,
          x1: it.x + it.w,
          y: it.y,
          fs: it.fontSize,
          bold: it.bold,
          page: p.page,
          lineId,
          zone: null,
          col: 'S',
        };
      } else {
        const needsSpace = gap > it.fontSize * 0.15 && !/\s$/.test(cur.text) && !/^\s/.test(it.str);
        cur.text += (needsSpace ? ' ' : '') + it.str;
        cur.x1 = Math.max(cur.x1, it.x + it.w);
        cur.bold = cur.bold && it.bold;
        // A fragment's size and baseline come from its own text, not from the other column's line.
        if (it.fontSize > cur.fs) {
          cur.fs = it.fontSize;
          cur.y = it.y;
        }
      }
    }
    if (cur) out.push(cur);
  }
  for (const f of out) {
    f.text = f.text.trim();
    if (f.y > p.height * (1 - MARGIN_ZONE)) f.zone = 'top';
    else if (f.y < p.height * MARGIN_ZONE) f.zone = 'bottom';
  }
  return out.filter((f) => f.text !== '');
}

// ---------- Phase B: running headers, footers, page numbers ----------

const PAGE_NUM = /^(page\s*)?[-–—]?\s*(\d{1,4}|[ivxlcdm]{1,6})\s*[-–—]?(\s*(of|\/)\s*\d{1,4})?$/i;
const normalizeRepeat = (s: string) => s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

export function removeRunningText(pages: Fragment[][]): Fragment[][] {
  const counts = new Map<string, number>();
  for (const frags of pages) {
    const seen = new Set<string>();
    for (const f of frags) if (f.zone) seen.add(f.zone + '|' + normalizeRepeat(f.text));
    for (const k of seen) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const threshold = Math.max(2, Math.ceil(pages.length * 0.4));
  return pages.map((frags) =>
    frags.filter((f) => {
      if (!f.zone) return true;
      if (PAGE_NUM.test(f.text)) return false;
      return pages.length < 2 || (counts.get(f.zone + '|' + normalizeRepeat(f.text)) ?? 0) < threshold;
    }),
  );
}

// ---------- Phase C: columns and reading order ----------

function assignColumns(frags: Fragment[], pageWidth: number): void {
  const body = frags.filter((f) => !f.zone && f.text.length > 3);
  if (body.length < 6) return;
  // Find the widest vertical strip in the middle of the page that no fragment crosses.
  const lo = pageWidth * 0.3;
  const hi = pageWidth * 0.7;
  const step = 2;
  const blocked: boolean[] = [];
  for (let x = lo; x <= hi; x += step) {
    const crossing = body.filter((f) => f.x0 < x && f.x1 > x).length;
    // Allow a few crossers (a title or a full-width figure caption); they become 'F'.
    blocked.push(crossing > Math.max(1, body.length * 0.12));
  }
  let best = { start: -1, len: 0 };
  let run = { start: -1, len: 0 };
  blocked.forEach((b, i) => {
    if (!b) {
      if (run.start < 0) run = { start: i, len: 0 };
      run.len++;
      if (run.len > best.len) best = { ...run };
    } else run = { start: -1, len: 0 };
  });
  const fs = median(body.map((f) => f.fs));
  if (best.len * step < fs * 0.8) return;
  const gutter = lo + (best.start + best.len / 2) * step;
  const left = body.filter((f) => f.x1 <= gutter).length;
  const right = body.filter((f) => f.x0 >= gutter).length;
  if (left < body.length * 0.25 || right < body.length * 0.25) return;
  for (const f of frags) f.col = f.x1 <= gutter + 1 ? 'L' : f.x0 >= gutter - 1 ? 'R' : 'F';
}

function orderPage(frags: Fragment[], pageWidth: number): Unit[] {
  assignColumns(frags, pageWidth);
  // Group fragments by line to spot table rows (3+ cells in the same column on one line).
  const byLine = new Map<number, Fragment[]>();
  for (const f of frags) byLine.set(f.lineId, [...(byLine.get(f.lineId) ?? []), f]);
  const rowOf = new Map<Fragment, Fragment[]>();
  for (const line of byLine.values()) {
    for (const col of ['L', 'R', 'F', 'S'] as const) {
      const cells = line.filter((f) => f.col === col).sort((a, b) => a.x0 - b.x0);
      if (cells.length >= 3) cells.forEach((c) => rowOf.set(c, cells));
    }
  }

  const units: Unit[] = [];
  const emitted = new Set<Fragment[]>();
  const push = (f: Fragment) => {
    const row = rowOf.get(f);
    if (row) {
      if (!emitted.has(row)) {
        emitted.add(row);
        units.push({ type: 'row', cells: row });
      }
    } else units.push({ type: 'frag', f });
  };

  const sorted = [...frags].sort((a, b) => b.y - a.y || a.x0 - b.x0);
  let band: Fragment[] = [];
  const flush = () => {
    band.filter((f) => f.col === 'L').forEach(push);
    band.filter((f) => f.col === 'R').forEach(push);
    band = [];
  };
  for (const f of sorted) {
    if (f.col === 'L' || f.col === 'R') band.push(f);
    else {
      flush();
      push(f);
    }
  }
  flush();
  return units;
}

// ---------- Phase D: units → blocks ----------

const LIST_ITEM = /^(?:[•▪◦‣●○■□–\-*]|\d{1,2}[.)]|[a-z][.)]|\((?:[a-z]|[ivx]{1,4}|\d{1,2})\))\s+\S/;
const CAPTION = /^(?:figure|fig\.|table|chart|image|plate)\s*[\dIVX]+[.:]/i;
const TERMINAL = /[.!?:;"”’)\]]$/;
const SKIP_HEADING =
  /^(?:\d+(?:\.\d+)*\.?\s*)?(references|bibliography|works cited|literature cited|acknowledge?ments?|citations)\b/i;

export function joinLines(prev: string, next: string): string {
  if (/[A-Za-z]-$/.test(prev) && /^[a-z]/.test(next)) return prev.slice(0, -1) + next;
  return prev + ' ' + next;
}

export const DEBUG = { frags: false };

export function buildBlocks(pages: RawPage[]): Block[] {
  lineCounter = 0;
  const fragPages = removeRunningText(pages.map(pageFragments));
  const all = fragPages.flat();
  if (!all.length) return [];

  // Body font size = the size that covers the most characters.
  const sizeChars = new Map<number, number>();
  for (const f of all) {
    const k = Math.round(f.fs * 2) / 2;
    sizeChars.set(k, (sizeChars.get(k) ?? 0) + f.text.length);
  }
  const bodyFs = [...sizeChars.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const headingSizes = [...new Set(all.filter((f) => isHeadingFrag(f, bodyFs)).map((f) => Math.round(f.fs * 2) / 2))].sort(
    (a, b) => b - a,
  );

  const blocks: Block[] = [];
  let open: (Block & { last?: Fragment }) | null = null;
  let tableRows: Fragment[][] = [];

  const close = () => {
    if (open) {
      delete open.last;
      blocks.push(open);
    }
    open = null;
  };
  const closeTable = () => {
    if (!tableRows.length) return;
    if (tableRows.length >= 2) {
      close();
      blocks.push({
        kind: 'table',
        page: tableRows[0][0].page,
        rows: tableRows.map((r) => r.map((c) => c.text)),
        text: tableRows.map((r) => r.map((c) => c.text).join(' | ')).join('\n'),
      });
    } else {
      // A single "row" is just a line with wide gaps; read it as text.
      handleFrag({ ...tableRows[0][0], text: tableRows[0].map((c) => c.text).join(' ') });
    }
    tableRows = [];
  };

  const lineGap = (fs: number) => fs * 1.25;

  function handleFrag(f: Fragment) {
    const text = f.text;
    if (isHeadingFrag(f, bodyFs)) {
      const level = headingSizes.indexOf(Math.round(f.fs * 2) / 2) + 1 || headingSizes.length + 1;
      const o = open as (Block & { last?: Fragment }) | null;
      // Multi-line headings: same size, directly below.
      if (o && o.kind === 'heading' && o.last && o.last.page === f.page && Math.abs(o.last.fs - f.fs) < 0.6 && o.last.y - f.y < f.fs * 2) {
        o.text = joinLines(o.text, text);
        o.last = f;
        return;
      }
      close();
      open = { kind: 'heading', text, page: f.page, level, last: f };
      return;
    }
    const isList = LIST_ITEM.test(text);
    const isCaption = CAPTION.test(text);
    const o = open as (Block & { last?: Fragment }) | null;
    if (o && o.kind !== 'heading' && o.last && !isList && !isCaption) {
      const p = o.last;
      const sameFlow = p.page === f.page && p.col === f.col;
      let cont: boolean;
      if (sameFlow) {
        const dy = p.y - f.y;
        const indent = f.x0 - p.x0;
        const prevShort = /[.!?:"”]$/.test(p.text) && f.x0 < p.x0 + f.fs; // last line of a paragraph
        cont = dy > 0 && dy < lineGap(f.fs) * 1.45 && indent < f.fs * 1.2 && !(prevShort && p.x1 < maxRight(p) - f.fs * 3);
        if (o.kind === 'list' && indent < -f.fs * 0.5) cont = false;
      } else {
        // Column or page break: keep going if the sentence clearly continues.
        cont = !TERMINAL.test(p.text) || /^[a-z]/.test(text);
      }
      if (cont && Math.abs(f.fs - p.fs) < bodyFs * 0.2) {
        o.text = joinLines(o.text, text);
        o.last = f;
        return;
      }
    }
    close();
    open = { kind: isList ? 'list' : isCaption ? 'caption' : 'paragraph', text, page: f.page, last: f };
  }

  // Right edge of the column a fragment sits in (for "short last line" detection).
  const rightEdges = new Map<string, number>();
  for (const f of all) {
    const k = f.page + f.col;
    rightEdges.set(k, Math.max(rightEdges.get(k) ?? 0, f.x1));
  }
  const maxRight = (f: Fragment) => rightEdges.get(f.page + f.col) ?? f.x1;

  fragPages.forEach((frags, i) => {
    const units = orderPage(frags, pages[i].width);
    if (DEBUG.frags) console.log(units.map((u) => (u.type === 'row' ? 'ROW ' + u.cells.map((c) => c.text).join('|') : `${u.f.col} y${u.f.y.toFixed(0)} x${u.f.x0.toFixed(0)}-${u.f.x1.toFixed(0)} fs${u.f.fs} ${u.f.text}`)).join('\n'));
    for (const u of units) {
      if (u.type === 'row') {
        tableRows.push(u.cells);
        continue;
      }
      closeTable();
      handleFrag(u.f);
    }
    closeTable();
  });
  close();

  markSkippable(blocks);
  return blocks;
}

function isHeadingFrag(f: Fragment, bodyFs: number): boolean {
  const t = f.text;
  if (t.length > 160 || t.length < 2) return false;
  if (/[,;]$/.test(t) || LIST_ITEM.test(t) || CAPTION.test(t)) return false;
  if (!/[A-Za-zÀ-￿]/.test(t)) return false;
  return f.fs >= bodyFs * 1.15;
}

function markSkippable(blocks: Block[]): void {
  let skipLevel: number | null = null;
  for (const b of blocks) {
    if (b.kind === 'heading') {
      const lvl = b.level ?? 9;
      if (skipLevel !== null && lvl <= skipLevel) skipLevel = null;
      if (SKIP_HEADING.test(b.text)) skipLevel = lvl;
    }
    if (skipLevel !== null) b.skippable = true;
  }
}
