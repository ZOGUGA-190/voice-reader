import type { RawItem, RawPage, ReaderDoc } from '../types';
import { buildBlocks } from '../text/layout';
import { buildChapters } from '../text/segment';

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
export type PdfPage = Awaited<ReturnType<Awaited<ReturnType<PdfJs['getDocument']>['promise']>['getPage']>>;
let pdfjsPromise: Promise<PdfJs> | null = null;

/** pdf.js is loaded only when the first PDF is opened (keeps app start-up light). */
export function loadPdfJs(workerSrc?: string): Promise<PdfJs> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs').then((m) => {
    if (workerSrc) m.GlobalWorkerOptions.workerSrc = workerSrc;
    return m;
  });
  return pdfjsPromise;
}

export async function hashBytes(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface OutlineNode {
  title: string;
  dest: string | unknown[] | null;
  items: OutlineNode[];
}

export async function extractDocument(
  data: ArrayBuffer,
  fileName: string,
  opts: {
    workerSrc?: string;
    onProgress?: (done: number, total: number) => void;
    /** Recognizes text on a scanned page (returns PDF-space items). Omit to skip OCR. */
    ocrPage?: (page: PdfPage, pageHeight: number) => Promise<RawItem[]>;
    onOcrProgress?: (done: number, total: number) => void;
  } = {},
): Promise<{ doc: ReaderDoc; pages: RawPage[] }> {
  const id = await hashBytes(data);
  const pdfjs = await loadPdfJs(opts.workerSrc);
  // pdf.js takes ownership of the buffer, so give it a copy.
  const task = pdfjs.getDocument({ data: new Uint8Array(data.slice(0)), verbosity: 0 });
  const pdf = await task.promise;

  const pages: RawPage[] = [];
  const scannedPages: number[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items: RawPage['items'] = [];
    let chars = 0;
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      const t = it.transform as number[];
      const fontSize = Math.hypot(t[2], t[3]) || Math.abs(t[3]);
      items.push({ str: it.str, x: t[4], y: t[5], w: it.width, fontSize, bold: false });
      chars += it.str.trim().length;
    }
    if (chars < 15) scannedPages.push(n);
    pages.push({ page: n, width: vp.width, height: vp.height, items });
    page.cleanup();
    opts.onProgress?.(n, pdf.numPages);
  }

  const ocrPages: number[] = [];
  if (opts.ocrPage && scannedPages.length) {
    for (const [i, n] of [...scannedPages].entries()) {
      opts.onOcrProgress?.(i, scannedPages.length);
      const page = await pdf.getPage(n);
      const items = await opts.ocrPage(page, pages[n - 1].height);
      page.cleanup();
      if (items.length) {
        pages[n - 1].items = items;
        ocrPages.push(n);
      }
    }
    opts.onOcrProgress?.(scannedPages.length, scannedPages.length);
  }

  const outline: { title: string; page: number; level: number }[] = [];
  try {
    const nodes = ((await pdf.getOutline()) ?? []) as OutlineNode[];
    const walk = async (list: OutlineNode[], level: number) => {
      for (const node of list) {
        let dest = node.dest;
        if (typeof dest === 'string') dest = await pdf.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) {
          const idx = await pdf.getPageIndex(dest[0] as Parameters<typeof pdf.getPageIndex>[0]);
          outline.push({ title: node.title.trim(), page: idx + 1, level });
        }
        if (level < 2 && node.items?.length) await walk(node.items, level + 1);
      }
    };
    await walk(nodes, 1);
  } catch {
    /* outline is optional */
  }

  let title = '';
  try {
    const meta = await pdf.getMetadata();
    title = String((meta.info as Record<string, unknown>)?.Title ?? '').trim();
  } catch {
    /* ignore */
  }
  await task.destroy();

  const blocks = buildBlocks(pages);
  const firstHeading = blocks.find((b) => b.kind === 'heading');
  if (!title || /^(untitled|microsoft word|document\d*)/i.test(title)) {
    title = firstHeading?.text ?? fileName.replace(/\.pdf$/i, '');
  }
  return {
    doc: {
      id,
      title: title.slice(0, 140),
      pageCount: pages.length,
      blocks,
      chapters: buildChapters(blocks, outline),
      scannedPages: scannedPages.filter((n) => !ocrPages.includes(n)),
      ocrPages,
    },
    pages,
  };
}
