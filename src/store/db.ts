/** Tiny IndexedDB layer: documents, reading progress, and a capped audio cache. */
import type { ReaderDoc } from '../types';

const DB_NAME = 'voice-reader';
const AUDIO_CAP_BYTES = 800 * 1024 * 1024; // ≈ 4.5 hours of speech (prepared documents); oldest audio is evicted first

export interface DocMeta {
  id: string;
  title: string;
  pageCount: number;
  addedAt: number;
  openedAt: number;
}
export interface Progress {
  id: string;
  sentence: number;
  total: number;
  updatedAt: number;
}
interface AudioRow {
  key: string;
  docId: string;
  blob: Blob;
  bytes: number;
  at: number;
}

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('docs', { keyPath: 'id' });
      d.createObjectStore('meta', { keyPath: 'id' });
      d.createObjectStore('progress', { keyPath: 'id' });
      const audio = d.createObjectStore('audio', { keyPath: 'key' });
      audio.createIndex('at', 'at');
      audio.createIndex('docId', 'docId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

const wrap = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

async function store(name: string, mode: IDBTransactionMode = 'readonly') {
  return (await db()).transaction(name, mode).objectStore(name);
}

export async function saveDoc(doc: ReaderDoc): Promise<void> {
  const now = Date.now();
  const existing = (await wrap((await store('meta')).get(doc.id))) as DocMeta | undefined;
  await wrap((await store('docs', 'readwrite')).put(doc));
  await wrap(
    (await store('meta', 'readwrite')).put({
      id: doc.id,
      title: doc.title,
      pageCount: doc.pageCount,
      addedAt: existing?.addedAt ?? now,
      openedAt: now,
    } satisfies DocMeta),
  );
}

export async function loadDoc(id: string): Promise<ReaderDoc | undefined> {
  const doc = (await wrap((await store('docs')).get(id))) as ReaderDoc | undefined;
  if (doc) {
    const meta = (await wrap((await store('meta')).get(id))) as DocMeta | undefined;
    if (meta) await wrap((await store('meta', 'readwrite')).put({ ...meta, openedAt: Date.now() }));
  }
  return doc;
}

export async function listDocs(): Promise<(DocMeta & { progress?: Progress })[]> {
  const metas = (await wrap((await store('meta')).getAll())) as DocMeta[];
  const progress = (await wrap((await store('progress')).getAll())) as Progress[];
  const byId = new Map(progress.map((p) => [p.id, p]));
  return metas.sort((a, b) => b.openedAt - a.openedAt).map((m) => ({ ...m, progress: byId.get(m.id) }));
}

export async function deleteDoc(id: string): Promise<void> {
  for (const name of ['docs', 'meta', 'progress']) await wrap((await store(name, 'readwrite')).delete(id));
  const audio = await store('audio', 'readwrite');
  const keys = await wrap(audio.index('docId').getAllKeys(IDBKeyRange.only(id)));
  for (const k of keys) audio.delete(k);
}

export async function saveProgress(p: Progress): Promise<void> {
  await wrap((await store('progress', 'readwrite')).put(p));
}
export async function getProgress(id: string): Promise<Progress | undefined> {
  return (await wrap((await store('progress')).get(id))) as Progress | undefined;
}

// ---------- audio cache ----------

export async function getAudio(key: string): Promise<Blob | undefined> {
  const row = (await wrap((await store('audio')).get(key))) as AudioRow | undefined;
  return row?.blob;
}

/** Counts how many of these audio keys are saved (one read transaction, no audio loaded). */
export async function countAudio(keys: string[]): Promise<number> {
  const s = await store('audio');
  const hits = await Promise.all(keys.map((k) => wrap(s.getKey(k))));
  return hits.filter((k) => k !== undefined).length;
}

let writesSinceEvict = 0;
export async function putAudio(key: string, docId: string, blob: Blob): Promise<void> {
  await wrap((await store('audio', 'readwrite')).put({ key, docId, blob, bytes: blob.size, at: Date.now() } satisfies AudioRow));
  if (++writesSinceEvict >= 25) {
    writesSinceEvict = 0;
    await evictAudio();
  }
}

export async function audioBytes(): Promise<number> {
  const rows = (await wrap((await store('audio')).getAll())) as AudioRow[];
  return rows.reduce((n, r) => n + r.bytes, 0);
}

async function evictAudio(): Promise<void> {
  const s = await store('audio', 'readwrite');
  const rows = (await wrap(s.index('at').getAll())) as AudioRow[]; // oldest first
  let total = rows.reduce((n, r) => n + r.bytes, 0);
  for (const r of rows) {
    if (total <= AUDIO_CAP_BYTES) break;
    s.delete(r.key);
    total -= r.bytes;
  }
}

export async function clearAudio(): Promise<void> {
  await wrap((await store('audio', 'readwrite')).clear());
}

/** Short stable hash for cache keys. */
export function hashText(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + s.length.toString(36);
}
