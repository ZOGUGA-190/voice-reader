/**
 * Text recognition for scanned pages, fully on the phone (Tesseract). Loaded only when a PDF
 * actually has scanned pages, run once per document (results are saved with it), then shut down.
 * Recognized words become positioned items, so the same layout engine (columns, headers,
 * headings...) cleans scanned pages too.
 */
import type { RawItem } from '../types';

type TesseractWorker = import('tesseract.js').Worker;
let workerP: Promise<TesseractWorker> | null = null;

function base(): string {
  return new URL('ocr/', document.baseURI).href;
}

async function getWorker(): Promise<TesseractWorker> {
  workerP ??= import('tesseract.js').then(({ createWorker, OEM }) =>
    createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: base() + 'worker.min.js',
      corePath: base(),
      langPath: base().replace(/\/$/, ''),
      gzip: true,
      workerBlobURL: false,
    }),
  );
  return workerP;
}

export async function stopOcr(): Promise<void> {
  const w = workerP;
  workerP = null;
  if (w) await (await w).terminate();
}

/** Recognizes a rendered page. `scale` is canvas pixels per PDF point; returns PDF-space items. */
export async function ocrCanvas(canvas: HTMLCanvasElement, scale: number, pageHeight: number): Promise<RawItem[]> {
  const worker = await getWorker();
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
  const items: RawItem[] = [];
  for (const block of data.blocks ?? []) {
    for (const para of block.paragraphs) {
      for (const line of para.lines) {
        if (line.confidence < 35 || !line.text.trim()) continue; // noise from photos and drawings
        const height = (line.rowAttributes?.rowHeight || line.bbox.y1 - line.bbox.y0) / scale;
        const baselineY = line.baseline && line.baseline.y0 > 0 ? (line.baseline.y0 + line.baseline.y1) / 2 : line.bbox.y1;
        const fontSize = Math.max(4, height * 0.82);
        for (const w of line.words) {
          if (!w.text.trim() || w.confidence < 20) continue;
          items.push({
            str: w.text,
            x: w.bbox.x0 / scale,
            y: pageHeight - baselineY / scale,
            w: (w.bbox.x1 - w.bbox.x0) / scale,
            fontSize,
            bold: false,
          });
        }
      }
    }
  }
  return items;
}
