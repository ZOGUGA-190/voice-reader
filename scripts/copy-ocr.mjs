// Copies the text-recognition engine and English data into public/ocr so OCR works offline
// and is served from our own origin (required by the cross-origin isolation headers).
import { copyFileSync, mkdirSync } from 'node:fs';
const nm = new URL('../node_modules/', import.meta.url);
const out = new URL('../public/ocr/', import.meta.url);
mkdirSync(out, { recursive: true });
const files = [
  ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js'],
  // "best_int": small (2.9 MB) and accurate, a good fit for phones.
  ['@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz'],
];
for (const [from, to] of files) copyFileSync(new URL(from, nm), new URL(to, out));
console.log(`OCR assets copied to public/ocr (${files.length} files)`);
