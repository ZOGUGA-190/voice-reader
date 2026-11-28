import './ui/styles.css';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { extractDocument, type PdfPage } from './pdf/extract';
import { Player, type PlayItem, type PlayerState } from './player/player';
import { estimateSeconds } from './player/buffer';
import { detectDevice, watchBattery, type PowerMode, type VoicePlan } from './power/power';
import { DocIndex } from './smart/ask';
import { keyPoints } from './smart/keypoints';
import { SmartBrain } from './smart/llm';
import { audioBytes, clearAudio, deleteDoc, getProgress, listDocs, loadDoc, saveDoc } from './store/db';
import { buildSentences, tableSpeech } from './text/segment';
import { toSpeech } from './text/speakable';
import { NATURAL_VOICES, NaturalVoice } from './tts/natural';
import { SystemVoice, systemVoices, voicesReady } from './tts/system';
import { DEFAULT_READING, type ReaderDoc, type ReadingOptions, type Sentence } from './types';
import { h, I, icon } from './ui/dom';

// ---------------- settings ----------------

interface Settings {
  power: PowerMode;
  voiceId: string;
  systemVoice: string;
  rate: number;
  keyPoints: boolean;
  /** Optional on-device language model for written answers and explanations. */
  smartAnswers: boolean;
  reading: ReadingOptions;
}
const SETTINGS_KEY = 'voice-reader:settings';
function loadSettings(): Settings {
  const base: Settings = { power: 'auto', voiceId: 'af_heart', systemVoice: '', rate: 1, keyPoints: false, smartAnswers: false, reading: { ...DEFAULT_READING } };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return { ...base, ...saved, reading: { ...base.reading, ...saved.reading } };
  } catch {
    return base;
  }
}
let settings = loadSettings();
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode */
  }
}

// ---------------- app wiring ----------------

const app = document.getElementById('app')!;
const audio = document.getElementById('audio') as HTMLAudioElement;
const device = await detectDevice();
const natural = new NaturalVoice();
const system = new SystemVoice();
system.voiceName = settings.systemVoice;
const brain = new SmartBrain(device);
brain.onProgress = (l, t) => modelOverlay(l, t, 'brain');

interface Current {
  doc: ReaderDoc;
  sentences: Sentence[];
  index: DocIndex;
  keep: Set<number>;
  spans: Map<number, HTMLElement[]>;
  tableEls: Map<number, HTMLElement>;
}
let cur: Current | null = null;
let lit: HTMLElement[] = [];
let lastUserScroll = 0;
let ui: ReturnType<typeof buildPlayerBar> | null = null;

const player = new Player(natural, system, audio, device, {
  state: (s) => ui?.setState(s),
  item: (it, pos) => {
    highlight(it);
    ui?.setPos(pos);
  },
  notice: (m) => toast(m),
  modelProgress: (l, t) => modelOverlay(l, t, 'voice'),
  plan: (p) => ui?.setPlan(p),
});
player.voiceId = settings.voiceId;
player.rate = settings.rate;
player.setMode(settings.power);

watchBattery((battery) => player.setDevice({ ...device, battery }));

// Audio saved by older versions may be distorted (they ran the voice in half precision): clear it once.
const AUDIO_VERSION = '2';
try {
  if (localStorage.getItem('voice-reader:audio-version') !== AUDIO_VERSION) {
    clearAudio()
      .then(() => localStorage.setItem('voice-reader:audio-version', AUDIO_VERSION))
      .catch(() => {});
  }
} catch {
  /* storage unavailable */
}

// Free the voice model's memory when the app is in the background and not speaking.
// (iOS closes memory-heavy background pages; reloading from cache takes a few seconds.)
document.addEventListener('visibilitychange', () => {
  if (document.hidden && player.state !== 'playing' && player.state !== 'buffering') natural.unload();
  if (document.hidden) brain.unload();
});
window.addEventListener('scroll', () => (lastUserScroll = Date.now()), { passive: true });
window.addEventListener('touchmove', () => (lastUserScroll = Date.now()), { passive: true });

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// ---------------- library ----------------

async function showLibrary() {
  player.pause();
  cur = null;
  ui = null;
  const docs = await listDocs();
  const input = h('input', { type: 'file', accept: 'application/pdf,.pdf', hidden: true, onchange: () => input.files?.[0] && openFile(input.files[0]) });

  const list = docs.length
    ? h(
        'ul',
        { class: 'doc-list' },
        ...docs.map((d) => {
          const pct = d.progress && d.progress.total ? Math.round(((d.progress.sentence + 1) / d.progress.total) * 100) : 0;
          return h(
            'li',
            { class: 'doc-card' },
            h(
              'button',
              { class: 'meta', onclick: () => openSaved(d.id) },
              h('div', { class: 'title' }, d.title),
              h('div', { class: 'sub' }, `${d.pageCount} ${d.pageCount === 1 ? 'page' : 'pages'}${pct ? ` · ${pct}% listened` : ''}`),
              h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })),
            ),
            h(
              'button',
              {
                class: 'icon-btn',
                'aria-label': `Delete ${d.title}`,
                onclick: async () => {
                  if (!confirm(`Remove “${d.title}” from this phone?`)) return;
                  await deleteDoc(d.id);
                  showLibrary();
                },
              },
              icon(I.trash),
            ),
          );
        }),
      )
    : h('div', { class: 'empty' }, 'No documents yet. Open a PDF to start listening.');

  app.replaceChildren(
    h('header', { class: 'topbar' }, h('h1', {}, 'Voice Reader'), h('button', { class: 'icon-btn', 'aria-label': 'Settings', onclick: () => openSettings() }, icon(I.gear))),
    h(
      'main',
      { class: 'library' },
      h('section', { class: 'hero' }, h('h2', {}, 'Listen to any PDF.'), h('p', {}, 'Natural voice, smart cleanup, works offline. Everything stays on your phone.')),
      h('button', { class: 'open-btn', onclick: () => input.click() }, icon(I.file), 'Open a PDF'),
      input,
      docs.length ? h('p', { class: 'section-label' }, 'Your documents') : null,
      list,
      h(
        'div',
        { class: 'features' },
        feature('Skips the clutter', 'Page numbers, headers, citations and references.'),
        feature('Reads like a person', 'Columns in order, units and links said properly.'),
        feature('Key points mode', 'Hear just the important sentences.'),
        feature('Ask the document', 'Find and hear where it answers your question.'),
      ),
    ),
  );
}
const feature = (t: string, d: string) => h('div', { class: 'feature' }, h('b', {}, t), h('span', {}, d));

async function openFile(file: File) {
  const overlay = h('div', { class: 'overlay' }, h('div', { class: 'box' }, h('div', {}, 'Reading your PDF…'), h('div', { class: 'bar' }, h('i', { style: 'width:0%' }))));
  document.body.append(overlay);
  try {
    const data = await file.arrayBuffer();
    const say = (msg: string, frac: number) => {
      overlay.querySelector('.box > div')!.textContent = msg;
      (overlay.querySelector('.bar > i') as HTMLElement).style.width = `${Math.round(frac * 100)}%`;
    };
    let usedOcr = false;
    const { doc } = await extractDocument(data, file.name, {
      workerSrc: pdfWorkerUrl,
      onProgress: (n, total) => say(`Reading page ${n} of ${total}…`, n / total),
      ocrPage: (page, h) => ((usedOcr = true), recognizePage(page, h)),
      onOcrProgress: (n, total) => say(`Recognizing text on scanned page ${Math.min(n + 1, total)} of ${total}… (one time only)`, n / total),
    });
    if (usedOcr) import('./pdf/ocr').then((m) => m.stopOcr()); // free the OCR engine right away
    if (!doc.blocks.length) {
      toast('No readable text found in this PDF.');
      return;
    }
    await saveDoc(doc);
    // Ask the browser not to clear our storage under pressure (keeps the library and voice cache).
    navigator.storage?.persist?.().catch(() => {});
    await openReader(doc);
  } catch (e) {
    toast(`Could not open this PDF: ${(e as Error).message}`);
  } finally {
    overlay.remove();
  }
}

/** Renders a scanned page to a canvas and reads its text on the phone (lazy-loads OCR). */
async function recognizePage(page: PdfPage, pageHeight: number) {
  const { ocrCanvas } = await import('./pdf/ocr');
  const base = page.getViewport({ scale: 1 });
  // ~2000 px on the long side: sharp enough for OCR, small enough for phone memory.
  const scale = Math.min(3, 2000 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport }).promise;
  try {
    return await ocrCanvas(canvas, scale, pageHeight);
  } finally {
    canvas.width = canvas.height = 0; // release the bitmap memory now
  }
}

async function openSaved(id: string) {
  const doc = await loadDoc(id);
  if (doc) openReader(doc);
}

// ---------------- reader ----------------

async function openReader(doc: ReaderDoc) {
  const sentences = buildSentences(doc.blocks, settings.reading);
  cur = {
    doc,
    sentences,
    index: new DocIndex(sentences, doc.blocks),
    keep: keyPoints(sentences, doc.blocks),
    spans: new Map(),
    tableEls: new Map(),
  };
  const content = renderDocument(cur);
  ui = buildPlayerBar();
  app.replaceChildren(
    h(
      'header',
      { class: 'topbar' },
      h('button', { class: 'icon-btn', 'aria-label': 'Back to library', onclick: () => showLibrary() }, icon(I.back)),
      h('h1', {}, doc.title),
      doc.chapters.length ? h('button', { class: 'icon-btn', 'aria-label': 'Chapters', onclick: () => openChapters() }, icon(I.list)) : null,
      h('button', { class: 'icon-btn', 'aria-label': 'Settings', onclick: () => openSettings() }, icon(I.gear)),
    ),
    content,
    ui.el,
  );
  window.scrollTo(0, 0);
  player.docId = doc.id;
  player.title = doc.title;
  player.totalSentences = sentences.length;
  const progress = await getProgress(doc.id);
  loadPlaylist(progress?.sentence ?? 0);
  await refreshPrepared();
  ui.setPlan(player.currentPlan);
  if (progress?.sentence) {
    highlight(player.items[player.pos], true);
    toast('Picking up where you left off.');
  }
}

// ---------------- prepare natural audio in advance ----------------

const allSpeech = () => (cur ? cur.sentences.map((s) => ({ speech: s.speech, pauseMs: s.pauseAfterMs })) : []);
let preparedCount = 0;
let stopPreparing = false;

async function refreshPrepared() {
  const list = allSpeech();
  preparedCount = list.length ? await player.countPrepared(list).catch(() => 0) : 0;
  player.setPrepared(list.length > 0 && preparedCount === list.length);
}

async function togglePrepare() {
  if (!cur) return;
  if (player.isPreparing) {
    stopPreparing = true;
    return;
  }
  stopPreparing = false;
  const docId = cur.doc.id;
  // Keep the screen on while working: iOS pauses web apps when the screen locks.
  let lock: { release(): Promise<void> } | null = null;
  try {
    lock = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null;
  } catch {
    /* not supported */
  }
  ui?.setPrep('Preparing natural audio… (keep the app open)');
  const result = await player.prepareAll(
    allSpeech(),
    (done, total, eta) => {
      if (cur?.doc.id !== docId) return;
      const left = eta === undefined ? '' : eta < 90 ? ` · about ${Math.max(1, Math.round(eta))} s left` : ` · about ${Math.round(eta / 60)} min left`;
      ui?.setPrep(`Preparing natural audio: ${Math.round((done / total) * 100)}%${left}. Tap to stop.`);
    },
    () => stopPreparing || cur?.doc.id !== docId,
  );
  lock?.release().catch(() => {});
  ui?.setPrep(null);
  if (result === 'done') toast('Natural audio is ready. It now plays instantly, offline and with the screen locked.');
  else if (result === 'stopped') toast('Stopped. What was prepared is saved; tap again to continue.');
  if (cur?.doc.id === docId) await refreshPrepared();
  ui?.setPlan(player.currentPlan);
}

function loadPlaylist(startSentence: number) {
  if (!cur) return;
  const c = cur;
  const items = c.sentences
    .filter((s) => !settings.keyPoints || c.keep.has(s.id))
    .map((s) => ({ speech: s.speech, pauseMs: s.pauseAfterMs, sentence: s.id })); // same audio as full mode, so saved audio is reused
  player.setItems(items, startSentence);
  for (const [id, els] of c.spans) els.forEach((el) => el.classList.toggle('dim', settings.keyPoints && !c.keep.has(id)));
  ui?.setTotal(player.items.length);
  ui?.setPos(player.pos);
}

function renderDocument(c: Current): HTMLElement {
  const root = h('main', { class: 'reader' });
  if (c.doc.ocrPages?.length) {
    root.append(h('div', { class: 'scan-note' }, `Text on ${c.doc.ocrPages.length} scanned ${c.doc.ocrPages.length === 1 ? 'page was' : 'pages was'} recognized on your phone. A few words may be off.`));
  }
  if (c.doc.scannedPages.length) {
    root.append(
      h('div', { class: 'scan-note' }, `${c.doc.scannedPages.length === 1 ? 'Page' : 'Pages'} ${c.doc.scannedPages.slice(0, 6).join(', ')}${c.doc.scannedPages.length > 6 ? '…' : ''} have no readable text, so they are skipped.`),
    );
  }
  const byBlock = new Map<number, Sentence[]>();
  for (const s of c.sentences) byBlock.set(s.blockIndex, [...(byBlock.get(s.blockIndex) ?? []), s]);

  let lastPage = 0;
  let skipGroup: { el: HTMLButtonElement; blocks: number[] } | null = null;
  c.doc.blocks.forEach((b, bi) => {
    if (b.page !== lastPage && c.doc.pageCount > 1) {
      root.append(h('div', { class: 'page-mark' }, `Page ${b.page}`));
      lastPage = b.page;
    }
    if (b.skippable && settings.reading.skipReferences) {
      if (!skipGroup) {
        const blocks: number[] = [];
        const el = h('button', { class: 'skipped', onclick: () => listenToBlocks(blocks) }, `Skipped while reading: “${b.text.slice(0, 60)}”. Tap to listen to it.`);
        skipGroup = { el, blocks };
        root.append(el);
      }
      skipGroup.blocks.push(bi);
      return;
    }
    skipGroup = null;
    const sents = byBlock.get(bi) ?? [];
    if (b.kind === 'table' && b.rows) {
      const [head, ...body] = b.rows;
      const wrap = h(
        'div',
        { class: 'table-wrap', role: 'button', tabindex: 0, 'aria-label': 'Table. Tap to hear every row.', onclick: () => listenToTable(bi) },
        h('table', {}, h('thead', {}, h('tr', {}, ...head.map((x) => h('th', {}, x)))), h('tbody', {}, ...body.map((r) => h('tr', {}, ...r.map((x) => h('td', {}, x)))))),
        h('div', { class: 'table-hint' }, 'Tap to hear every row'),
      );
      c.tableEls.set(bi, wrap);
      for (const s of sents) c.spans.set(s.id, [wrap]);
      root.append(wrap);
      return;
    }
    const tag = b.kind === 'heading' ? (`h${Math.min(4, (b.level ?? 1) + 1)}` as 'h2') : 'p';
    const el = h(tag, { class: b.kind === 'list' ? 'li' : b.kind === 'caption' ? 'caption' : '' });
    let lastSpan: HTMLElement | null = null;
    for (const s of sents) {
      if (!s.display) {
        if (lastSpan) c.spans.set(s.id, [lastSpan]); // continuation chunk of a long sentence
        continue;
      }
      const span = h('span', { class: 's', 'data-s': s.id, onclick: () => tapSentence(s.id) }, s.display);
      if (el.childNodes.length) el.append(' ');
      el.append(span);
      c.spans.set(s.id, [span]);
      lastSpan = span;
    }
    if (!sents.length) el.textContent = b.text;
    root.append(el);
  });
  return root;
}

function tapSentence(id: number) {
  player.seekToSentence(id);
  if (player.state !== 'playing' && player.state !== 'buffering') player.play();
}

function listenToTable(bi: number) {
  const b = cur?.doc.blocks[bi];
  if (!b?.rows) return;
  player.interject(tableSpeech(b.rows, 'full').map((s) => ({ speech: s, pauseMs: 300 })));
}

function listenToBlocks(blocks: number[]) {
  if (!cur) return;
  const sents = buildSentences(
    blocks.map((i) => ({ ...cur!.doc.blocks[i], skippable: false })),
    settings.reading,
  );
  player.interject(sents.map((s) => ({ speech: s.speech, pauseMs: s.pauseAfterMs })));
}

function highlight(item: PlayItem | undefined, scroll = false) {
  lit.forEach((el) => el.classList.remove('on'));
  lit = [];
  if (!cur || item?.sentence === undefined) return;
  lit = cur.spans.get(item.sentence) ?? [];
  lit.forEach((el) => el.classList.add('on'));
  const el = lit[0];
  if (!el) return;
  // Follow along, but never fight the listener's own scrolling.
  if (scroll || Date.now() - lastUserScroll > 5000) {
    const r = el.getBoundingClientRect();
    const playerTop = window.innerHeight - (ui?.el.offsetHeight ?? 150);
    if (r.top < 70 || r.bottom > playerTop - 20) el.scrollIntoView({ block: 'center', behavior: scroll ? 'auto' : 'smooth' });
  }
}

// ---------------- player bar ----------------

const SPEEDS = [0.8, 1, 1.15, 1.3, 1.5, 1.75, 2];

function buildPlayerBar() {
  const slider = h('input', { type: 'range', min: 0, max: 0, value: 0, 'aria-label': 'Position' }) as HTMLInputElement;
  const posLabel = h('span', {}, '');
  const leftLabel = h('span', {}, '');
  const playBtn = h('button', { class: 'play', 'aria-label': 'Play', onclick: () => player.toggle() }, icon(I.play));
  const speedBtn = h('button', { class: 'chip', 'aria-label': 'Speed', onclick: () => cycleSpeed() }, `${settings.rate}×`);
  const keyBtn = h('button', { class: `chip${settings.keyPoints ? ' on' : ''}`, 'aria-pressed': String(settings.keyPoints), onclick: () => toggleKeyPoints() }, icon(I.spark), 'Key');
  const status = h('button', { class: 'status', 'aria-live': 'polite', onclick: () => canPrepare && togglePrepare() }, '');
  let prepText: string | null = null;
  let canPrepare = false;
  let planText = '';
  let state: PlayerState = 'idle';

  slider.addEventListener('input', () => (posLabel.textContent = `${+slider.value + 1} / ${player.items.length}`));
  slider.addEventListener('change', () => player.seek(+slider.value));

  const el = h(
    'div',
    { class: 'player' },
    h(
      'div',
      { class: 'player-inner' },
      h('div', { class: 'progress' }, posLabel, slider, leftLabel),
      h(
        'div',
        { class: 'controls' },
        speedBtn,
        h(
          'div',
          { class: 'main' },
          h('button', { class: 'icon-btn', 'aria-label': 'Previous sentence', onclick: () => player.skip(-1) }, icon(I.prev)),
          playBtn,
          h('button', { class: 'icon-btn', 'aria-label': 'Next sentence', onclick: () => player.skip(1) }, icon(I.next)),
        ),
        h('div', { style: 'display:flex;gap:6px' }, keyBtn, h('button', { class: 'chip', 'aria-label': 'Ask the document', onclick: () => openAsk() }, icon(I.ask))),
      ),
      status,
    ),
  );

  function remaining() {
    let sec = 0;
    for (let i = player.pos; i < player.items.length; i++) sec += estimateSeconds(player.items[i].speech) + player.items[i].pauseMs / 1000;
    sec /= player.rate;
    return sec < 90 ? `${Math.max(1, Math.round(sec))} s left` : `${Math.round(sec / 60)} min left`;
  }
  function renderStatus() {
    status.textContent = prepText
      ? prepText
      : state === 'loading'
        ? 'Starting the natural voice…'
        : state === 'buffering'
          ? 'Making the next sentence…'
          : planText;
    status.classList.toggle('action', canPrepare);
  }

  return {
    el,
    setState(s: PlayerState) {
      state = s;
      const active = s === 'playing' || s === 'buffering' || s === 'loading';
      const waiting = s === 'loading' || s === 'buffering';
      const ic = icon(waiting ? I.loader : active ? I.pause : I.play);
      if (waiting) ic.classList.add('spin');
      playBtn.replaceChildren(ic);
      playBtn.setAttribute('aria-label', active ? 'Pause' : 'Play');
      renderStatus();
    },
    setPos(pos: number) {
      slider.value = String(pos);
      posLabel.textContent = `${Math.min(pos + 1, player.items.length)} / ${player.items.length}`;
      leftLabel.textContent = remaining();
    },
    setTotal(n: number) {
      slider.max = String(Math.max(0, n - 1));
    },
    setPlan(p: VoicePlan) {
      const kp = settings.keyPoints ? ' · Key points' : '';
      const ready = p.reason.includes('prepared in advance');
      const slow = p.engine === 'system' && settings.power !== 'saver';
      canPrepare = slow || player.isPreparing;
      planText = ready
        ? 'Natural voice · prepared' + kp
        : p.engine === 'natural'
          ? 'Natural voice' + kp
          : slow
            ? 'Phone voice · Tap here to prepare the natural voice' + kp
            : 'Phone voice (battery saver)' + kp;
      renderStatus();
    },
    setPrep(t: string | null) {
      prepText = t;
      canPrepare = t !== null || canPrepare;
      renderStatus();
    },
    setSpeed(r: number) {
      speedBtn.textContent = `${r}×`;
      leftLabel.textContent = remaining();
    },
    setKey(on: boolean) {
      keyBtn.classList.toggle('on', on);
      keyBtn.setAttribute('aria-pressed', String(on));
    },
  };
}

function cycleSpeed() {
  const i = SPEEDS.indexOf(settings.rate);
  settings.rate = SPEEDS[(i + 1) % SPEEDS.length];
  saveSettings();
  player.setRate(settings.rate);
  ui?.setSpeed(settings.rate);
}

function toggleKeyPoints() {
  settings.keyPoints = !settings.keyPoints;
  saveSettings();
  const at = player.items[player.pos]?.sentence ?? 0;
  loadPlaylist(at);
  ui?.setKey(settings.keyPoints);
  ui?.setPlan(player.currentPlan);
  toast(settings.keyPoints ? `Key points: about ${Math.round((player.items.length / Math.max(1, cur?.sentences.length ?? 1)) * 100)}% of the document.` : 'Reading everything.');
}

// ---------------- sheets ----------------

function sheet(title: string, body: HTMLElement): () => void {
  toastEl?.classList.remove('show');
  const scrim = h('div', { class: 'scrim' });
  const closeBtn = h('button', { class: 'btn', 'aria-label': `Close ${title}` }, 'Done');
  const panel = h(
    'div',
    { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'grab' }),
    h('div', { class: 'sheet-inner' }, h('div', { class: 'sheet-head' }, h('h3', {}, title), closeBtn), body),
  );
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
  const close = () => {
    document.removeEventListener('keydown', onKey);
    scrim.classList.remove('show');
    panel.classList.remove('show');
    setTimeout(() => (scrim.remove(), panel.remove()), 260);
  };
  scrim.addEventListener('click', close);
  closeBtn.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  document.body.append(scrim, panel);
  requestAnimationFrame(() => (scrim.classList.add('show'), panel.classList.add('show')));
  return close;
}

function openChapters() {
  if (!cur) return;
  const c = cur;
  const nowSentence = player.items[player.pos]?.sentence ?? 0;
  const nowBlock = c.sentences[nowSentence]?.blockIndex ?? 0;
  let currentIdx = -1;
  c.doc.chapters.forEach((ch, i) => ch.blockIndex <= nowBlock && (currentIdx = i));
  const close = sheet(
    'Chapters',
    h(
      'div',
      {},
      ...c.doc.chapters.map((ch, i) =>
        h(
          'button',
          {
            class: `chapter${ch.level > 1 ? ' sub' : ''}${i === currentIdx ? ' current' : ''}`,
            onclick: () => {
              const s = c.sentences.find((x) => x.blockIndex >= ch.blockIndex);
              close();
              if (s) {
                player.seekToSentence(s.id);
                highlight(player.items[player.pos], true);
              }
            },
          },
          ch.title,
        ),
      ),
    ),
  );
}

const SUMMARY_Q = /\b(summar|main (point|idea)|key (point|idea)|overview|tl;?dr|gist|what is (this|it) about)/i;

function openAsk() {
  if (!cur) return;
  const c = cur;
  const input = h('input', { type: 'text', placeholder: 'Ask about this document…', enterkeyhint: 'search', 'aria-label': 'Question' }) as HTMLInputElement;
  const results = h('div', {}, h('p', { class: 'hint' }, 'Try “what are the results?” or “summarize this”. Answers come from the document itself, found instantly on your phone.'));
  /** Streams an on-device AI answer into a card; speaks it when done if asked by voice. */
  const smartCard = (label: string, produce: (onPartial: (t: string) => void) => Promise<string>, speakWhenDone: boolean) => {
    const body = h('div', {}, brain.loaded ? 'Thinking…' : 'Starting the smart model…');
    const listen = h('button', { class: 'btn primary', disabled: true }, 'Listen');
    const card = h('div', { class: 'answer smart' }, h('div', { class: 'hint' }, label), body, h('div', { class: 'actions' }, listen));
    results.prepend(card);
    produce((t) => (body.textContent = t))
      .then((answer) => {
        body.textContent = answer;
        const speakIt = () => (close(), player.interject([{ speech: toSpeech(answer), pauseMs: 400 }]));
        listen.removeAttribute('disabled');
        listen.addEventListener('click', speakIt);
        if (speakWhenDone) speakIt();
      })
      .catch((e) => {
        body.textContent = `The smart model could not run here (${(e as Error).message}). Search results below still work.`;
      });
  };

  let askedByVoice = false;
  const run = () => {
    const q = input.value.trim();
    if (!q) return;
    const byVoice = askedByVoice;
    askedByVoice = false;
    results.replaceChildren();
    if (SUMMARY_Q.test(q)) {
      const top = c.sentences.filter((s) => c.keep.has(s.id) && c.doc.blocks[s.blockIndex].kind !== 'heading').slice(0, 8);
      if (settings.smartAnswers) {
        const excerpts = [{ page: 1, text: top.map((s) => s.display).join(' ') }];
        queueMicrotask(() => smartCard('Smart summary', (p) => brain.answer('Summarize what this document is about.', excerpts, p), byVoice));
      }
      results.append(
        h(
          'div',
          { class: 'answer' },
          h('div', {}, top.map((s) => s.display).join(' ')),
          h(
            'div',
            { class: 'actions' },
            h('button', { class: 'btn primary', onclick: () => (close(), player.interject([{ speech: 'Here is a quick summary.', pauseMs: 300 }, ...top.map((s) => ({ speech: s.speech, pauseMs: 350 }))])) }, 'Listen'),
            h('button', { class: 'btn', onclick: () => (close(), settings.keyPoints || toggleKeyPoints()) }, 'Key points mode'),
          ),
        ),
      );
      return;
    }
    const hits = c.index.search(q, 3);
    if (!hits.length) {
      results.append(h('p', { class: 'hint' }, 'I couldn’t find that in this document. Try different words.'));
      return;
    }
    if (settings.smartAnswers) {
      // The model only sees the few passages search found: short prompt, fast answer, little battery.
      const excerpts = hits.map((hit) => ({ page: c.doc.blocks[c.sentences[hit.start].blockIndex].page, text: hit.text + ' ' + hit.blocks.map((b) => (c.doc.blocks[b].kind === 'table' ? c.doc.blocks[b].text : '')).join(' ') }));
      queueMicrotask(() => smartCard('Smart answer', (p) => brain.answer(q, excerpts, p), byVoice));
    }
    for (const hit of hits) {
      const page = c.doc.blocks[c.sentences[hit.start].blockIndex].page;
      const table = hit.blocks.find((b) => c.doc.blocks[b].kind === 'table');
      results.append(
        h(
          'div',
          { class: 'answer' },
          h('div', { class: 'hint' }, `Page ${page}`),
          h('div', {}, hit.text),
          h(
            'div',
            { class: 'actions' },
            h(
              'button',
              {
                class: 'btn primary',
                onclick: () => {
                  close();
                  const speech = c.sentences.slice(hit.start, hit.end + 1).map((s) => ({ speech: s.speech, pauseMs: s.pauseAfterMs }));
                  const rows = table !== undefined ? tableSpeech(c.doc.blocks[table].rows!, 'full').slice(1).map((s) => ({ speech: s, pauseMs: 300 })) : [];
                  player.interject([{ speech: `On page ${page}, the document says:`, pauseMs: 250 }, ...speech, ...rows]);
                },
              },
              'Listen',
            ),
            h('button', { class: 'btn', onclick: () => (close(), player.seekToSentence(hit.start), highlight(player.items[player.pos], true)) }, 'Go there'),
          ),
        ),
      );
    }
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && run());

  // Voice questions where the browser supports it (Safari and Chrome do).
  const SR = (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike }).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;
  const mic = SR
    ? h('button', {
        class: 'chip',
        'aria-label': 'Ask by voice',
        onclick: () => {
          const rec = new SR();
          rec.lang = 'en-US';
          rec.interimResults = false;
          player.pause();
          mic!.classList.add('on');
          rec.onresult = (e) => {
            input.value = e.results[0][0].transcript;
            askedByVoice = true;
            run();
          };
          rec.onend = () => mic!.classList.remove('on');
          rec.onerror = () => mic!.classList.remove('on');
          rec.start();
        },
      }, icon(I.mic))
    : null;

  const explainBtn = settings.smartAnswers
    ? h(
        'button',
        {
          class: 'btn',
          style: 'margin-top:10px',
          onclick: () => {
            const sid = player.items[player.pos]?.sentence ?? 0;
            const block = c.doc.blocks[c.sentences[sid]?.blockIndex ?? 0];
            results.replaceChildren();
            smartCard(`Explaining: “${block.text.slice(0, 50)}…”`, (p) => brain.explain(block.text, p), false);
          },
        },
        'Explain the current part simply',
      )
    : null;
  const close = sheet('Ask the document', h('div', {}, h('div', { class: 'ask-box' }, input, mic, h('button', { class: 'chip on', onclick: run }, 'Ask')), explainBtn, results));
  setTimeout(() => input.focus(), 300);
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: (e: { results: { 0: { 0: { transcript: string } } } }) => void;
  onend: () => void;
  onerror: () => void;
  start(): void;
}

async function openSettings() {
  await voicesReady();
  const sel = (opts: [string, string][], value: string, onchange: (v: string) => void) => {
    const s = h('select', {}, ...opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l))) as HTMLSelectElement;
    s.addEventListener('change', () => onchange(s.value));
    return s;
  };
  const toggle = (checked: boolean, onchange: (v: boolean) => void) => {
    const t = h('input', { type: 'checkbox', class: 'switch', checked }) as HTMLInputElement;
    t.addEventListener('change', () => onchange(t.checked));
    return t;
  };
  const row = (label: string, hint: string, control: HTMLElement) => h('div', { class: 'row' }, h('label', {}, label, hint ? h('small', {}, hint) : null), control);
  const rebuild = () => {
    if (!cur) return;
    const at = player.items[player.pos]?.sentence ?? 0;
    openReader(cur.doc).then(() => (player.seekToSentence(at), highlight(player.items[player.pos], true)));
  };

  const planNote = h('small', {}, player.currentPlan.reason);
  const bytes = await audioBytes().catch(() => 0);
  const storage = h('small', {}, `${(bytes / 1048576).toFixed(0)} MB of saved audio (replays cost no battery).`);
  const sysVoices = systemVoices();

  sheet(
    'Settings',
    h(
      'div',
      {},
      row(
        'Voice and battery',
        '',
        sel(
          [
            ['auto', 'Auto (recommended)'],
            ['quality', 'Best quality'],
            ['balanced', 'Balanced'],
            ['saver', 'Battery saver'],
          ],
          settings.power,
          (v) => {
            settings.power = v as PowerMode;
            saveSettings();
            player.setMode(settings.power);
            planNote.textContent = player.currentPlan.reason;
          },
        ),
      ),
      h('div', { class: 'row' }, planNote),
      row(
        'Natural voice',
        'Downloads once, then works offline.',
        sel(NATURAL_VOICES.map((v) => [v.id, v.label]), settings.voiceId, (v) => {
          settings.voiceId = v;
          saveSettings();
          player.setVoice(v);
          refreshPrepared().then(() => ui?.setPlan(player.currentPlan));
        }),
      ),
      sysVoices.length
        ? row(
            'Phone voice',
            'Used in battery saver. On iPhone, add better voices in Settings › Accessibility › Spoken Content › Voices.',
            sel([['', 'Best available'], ...sysVoices.slice(0, 30).map((v) => [v.name, `${v.name} (${v.lang})`] as [string, string])], settings.systemVoice, (v) => {
              settings.systemVoice = v;
              system.voiceName = v;
              saveSettings();
            }),
          )
        : null,
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => player.interject([{ speech: toSpeech('Hello! This is how I sound. I can read your documents aloud, e.g. reports, papers and books.'), pauseMs: 200 }]) }, 'Preview voice')),
      row(
        'Smart answers (beta)',
        'A small AI model on your phone writes answers and explanations in its own words. One-time download of about 0.5 GB; runs only when you ask.',
        toggle(settings.smartAnswers, (v) => {
          settings.smartAnswers = v;
          saveSettings();
          if (!v) brain.unload();
        }),
      ),
      row('Skip citations', 'Leaves out [12] and (Smith et al., 2020).', toggle(settings.reading.skipCitations, (v) => ((settings.reading.skipCitations = v), saveSettings(), rebuild()))),
      row('Skip references', 'Skips reference lists and acknowledgements.', toggle(settings.reading.skipReferences, (v) => ((settings.reading.skipReferences = v), saveSettings(), rebuild()))),
      row(
        'Tables',
        '',
        sel(
          [
            ['summary', 'Describe briefly'],
            ['full', 'Read every row'],
          ],
          settings.reading.tables,
          (v) => ((settings.reading.tables = v as ReadingOptions['tables']), saveSettings(), rebuild()),
        ),
      ),
      h(
        'div',
        { class: 'row' },
        h('label', {}, 'Storage', storage),
        h('button', { class: 'btn danger', onclick: async () => (await clearAudio(), (storage.textContent = '0 MB of saved audio.')) }, 'Clear audio'),
      ),
      cur
        ? row(
            'Prepare natural audio',
            `Makes the natural voice for this whole document in advance (${preparedCount} of ${cur.sentences.length} sentences ready). Then it plays instantly, offline, and with the screen locked. Best done while charging.`,
            h('button', { class: 'btn primary', onclick: () => togglePrepare() }, player.isPreparing ? 'Stop' : preparedCount === cur.sentences.length ? 'Ready' : 'Prepare'),
          )
        : null,
      h(
        'p',
        { class: 'hint' },
        `Private by design: your PDFs never leave this phone. ` +
          `Voice speed on this phone: ${player.speed === undefined ? 'not measured yet' : `${(1 / player.speed).toFixed(1)}× real time${player.speed > 1 ? ' (too slow for live playback; use Prepare)' : ''}`}. ` +
          `Multi-core: ${self.crossOriginIsolated ? 'on' : 'off'}. Graphics acceleration: ${device.webgpu ? 'available' : 'not available'}.`,
      ),
    ),
  );
}

// ---------------- feedback ----------------

let toastEl: HTMLElement | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string) {
  toastEl ??= document.body.appendChild(h('div', { class: 'toast', role: 'status' }));
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl?.classList.remove('show'), 3800);
}

let overlayEl: HTMLElement | null = null;
function modelOverlay(loaded: number, total: number, what: 'voice' | 'brain') {
  if (total < 5e6 || loaded >= total) {
    overlayEl?.remove();
    overlayEl = null;
    return;
  }
  if (!overlayEl) {
    overlayEl = h(
      'div',
      { class: 'overlay' },
      h(
        'div',
        { class: 'box' },
        h('div', { class: 'msg' }, ''),
        h('div', { class: 'bar' }, h('i', { style: 'width:0%' })),
        h('p', { class: 'hint' }, 'One-time download. After this the voice works offline.'),
        what === 'voice'
          ? h('button', { class: 'btn', onclick: () => ((settings.power = 'saver'), saveSettings(), player.setMode('saver'), modelOverlay(1, 1, what)) }, 'Use the phone voice instead')
          : h('button', { class: 'btn', onclick: () => ((settings.smartAnswers = false), saveSettings(), brain.unload(), modelOverlay(1, 1, what)) }, 'Turn off smart answers'),
      ),
    );
    document.body.append(overlayEl);
  }
  overlayEl.querySelector('.msg')!.textContent = `Downloading the ${what === 'voice' ? 'natural voice' : 'smart model'}: ${Math.round((loaded / total) * 100)}% of ${Math.round(total / 1048576)} MB`;
  (overlayEl.querySelector('.bar > i') as HTMLElement).style.width = `${(loaded / total) * 100}%`;
}

showLibrary();
