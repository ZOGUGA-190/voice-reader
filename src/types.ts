/** A positioned run of text as pdf.js reports it (PDF coordinates: origin bottom-left). */
export interface RawItem {
  str: string;
  x: number;
  y: number;
  w: number;
  fontSize: number;
  bold: boolean;
}

export interface RawPage {
  page: number; // 1-based
  width: number;
  height: number;
  items: RawItem[];
}

export type BlockKind = 'heading' | 'paragraph' | 'list' | 'table' | 'caption';

export interface Block {
  kind: BlockKind;
  /** Text shown on screen (cleaned, but not rewritten for speech). */
  text: string;
  page: number;
  /** 1 = biggest heading. Only for headings. */
  level?: number;
  /** For tables: cell grid, first row is usually the header. */
  rows?: string[][];
  /** True when the block belongs to a section the reader skips by default (references, etc.). */
  skippable?: boolean;
}

export interface Chapter {
  title: string;
  blockIndex: number;
  level: number;
}

export interface Sentence {
  id: number;
  blockIndex: number;
  /** What the screen shows and highlights. */
  display: string;
  /** What the voice actually says (expanded units, cleaned symbols...). */
  speech: string;
  /** Silence to add after this sentence, in ms (headings and paragraph ends get longer pauses). */
  pauseAfterMs: number;
}

export interface ReaderDoc {
  id: string;
  title: string;
  pageCount: number;
  blocks: Block[];
  chapters: Chapter[];
  /** Pages that had no text layer (probably scanned images). */
  scannedPages: number[];
}

export interface ReadingOptions {
  skipCitations: boolean;
  skipReferences: boolean;
  tables: 'summary' | 'full';
}

export const DEFAULT_READING: ReadingOptions = {
  skipCitations: true,
  skipReferences: true,
  tables: 'summary',
};
