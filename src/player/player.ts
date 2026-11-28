import { naturalEngine, planVoice, RtfMeter, type DeviceInfo, type PowerMode, type VoicePlan } from '../power/power';
import { countAudio, getAudio, hashText, putAudio, saveProgress } from '../store/db';
import type { NaturalVoice } from '../tts/natural';
import type { SystemVoice } from '../tts/system';
import { estimateSeconds, nextToPrepare } from './buffer';

export interface PlayItem {
  key: string;
  speech: string;
  pauseMs: number;
  /** Index into the document's sentences (for highlighting); undefined for extras like answers. */
  sentence?: number;
}

export type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'buffering';

export interface PlayerEvents {
  state(s: PlayerState): void;
  item(item: PlayItem | undefined, pos: number): void;
  notice(msg: string): void;
  modelProgress(loaded: number, total: number): void;
  plan(p: VoicePlan): void;
}

export class Player {
  items: PlayItem[] = [];
  pos = 0;
  state: PlayerState = 'idle';
  rate = 1;
  voiceId = 'af_heart';
  mode: PowerMode = 'auto';
  docId = '';
  title = '';
  totalSentences = 0;

  private ready = new Map<string, { url: string; dur: number }>();
  private filling = false;
  private pumping = false;
  private rtf = new RtfMeter();
  /** Every sentence of the document has saved natural audio. */
  private prepared = false;
  private preparing = false;
  /** Set when a sentence took far too long to make: treat this phone as too slow for live synthesis. */
  private forcedSlow = false;
  private playedAny = false;
  private stallTimer: ReturnType<typeof setTimeout> | undefined;
  private plan: VoicePlan;
  private gen = 0; // bumps on every seek/stop so stale async work is ignored
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private natural: NaturalVoice,
    private system: SystemVoice,
    private audio: HTMLAudioElement,
    private device: DeviceInfo,
    private on: PlayerEvents,
  ) {
    this.plan = planVoice(this.mode, device, this.ctx());
    audio.preload = 'auto';
    (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
    audio.addEventListener('ended', () => this.advance());
    natural.onProgress = (l, t) => on.modelProgress(l, t);
    this.setupMediaSession();
  }

  get currentPlan(): VoicePlan {
    return this.plan;
  }

  setDevice(d: DeviceInfo): void {
    this.device = d;
    this.replan();
  }

  setMode(mode: PowerMode): void {
    this.mode = mode;
    this.replan();
  }

  setVoice(id: string): void {
    if (id === this.voiceId) return;
    this.voiceId = id;
    this.prepared = false; // saved audio is per voice
    this.items = this.items.map((it) => ({ ...it, key: this.keyFor(it.speech, it.pauseMs) }));
    this.dropBuffer();
    if (this.state === 'playing' || this.state === 'buffering') this.restartCurrent();
  }

  /** Loads a new reading list (whole document, key points...). Keeps position on `startSentence`. */
  setItems(items: Omit<PlayItem, 'key'>[], startSentence = 0): void {
    const wasPlaying = this.state === 'playing' || this.state === 'buffering';
    this.stopOutput();
    this.items = items.map((it) => ({ ...it, key: this.keyFor(it.speech, it.pauseMs) }));
    const idx = this.items.findIndex((it) => it.sentence !== undefined && it.sentence >= startSentence);
    this.pos = Math.max(0, idx);
    this.dropBuffer();
    this.on.item(this.items[this.pos], this.pos);
    if (wasPlaying) this.play();
  }

  /** Inserts extra speech (an answer, table rows, a voice preview) and plays it now; reading continues afterwards. */
  interject(extra: { speech: string; pauseMs: number }[]): void {
    this.stopOutput();
    const insertAt = Math.min(this.pos, this.items.length);
    const items = extra.map((e) => ({ ...e, key: this.keyFor(e.speech, e.pauseMs) }));
    this.items.splice(insertAt, 0, ...items);
    this.pos = insertAt;
    this.play(); // always a direct response to a tap
  }

  seekToSentence(sentence: number): void {
    const idx = this.items.findIndex((it) => it.sentence !== undefined && it.sentence >= sentence);
    if (idx >= 0) this.seek(idx);
  }

  seek(pos: number): void {
    const wasPlaying = this.state === 'playing' || this.state === 'buffering';
    this.stopOutput();
    this.pos = Math.max(0, Math.min(pos, this.items.length - 1));
    this.on.item(this.items[this.pos], this.pos);
    this.persist();
    if (wasPlaying) this.play();
    else this.setState('paused');
  }

  skip(delta: number): void {
    this.seek(this.pos + delta);
  }

  setRate(rate: number): void {
    this.rate = rate;
    // Speed changes are free: audio plays faster, nothing is re-synthesized.
    this.audio.playbackRate = rate;
    if (this.plan.engine === 'system' && this.state === 'playing') this.restartCurrent();
  }

  toggle(): void {
    if (this.state === 'playing' || this.state === 'buffering' || this.state === 'loading') this.pause();
    else this.play();
  }

  async play(): Promise<void> {
    if (!this.items.length) return;
    if (this.pos >= this.items.length) this.pos = 0;
    const g = ++this.gen;
    if (this.plan.engine === 'natural' && !this.natural.loaded) {
      this.setState('loading');
      try {
        await this.natural.load(this.plan);
      } catch (e) {
        if (g !== this.gen) return;
        this.on.notice(`Natural voice could not load (${(e as Error).message}). Using the phone voice.`);
        this.plan = planVoice('saver', this.device);
        this.on.plan(this.plan);
      }
      if (g !== this.gen) return;
    }
    this.setState('playing');
    this.playCurrent(g);
  }

  pause(): void {
    this.gen++;
    this.audio.pause();
    this.system.stop();
    this.filling = false; // no synthesis while paused — the phone can sleep
    this.setState('paused');
    this.persist(true);
  }

  // ---------------- internals ----------------

  private keyFor(speech: string, pauseMs: number): string {
    return `${this.voiceId}|${pauseMs}|${hashText(speech)}`;
  }

  private ctx() {
    return { rtf: this.forcedSlow ? 9 : this.rtf.value, prepared: this.prepared };
  }

  private setState(s: PlayerState) {
    this.state = s;
    clearTimeout(this.stallTimer);
    // Stall guard: never leave the listener in silence. If live synthesis can't produce the next
    // sentence quickly, switch (in Auto) to the phone voice instead of waiting.
    if (s === 'buffering' && this.mode === 'auto' && this.plan.engine === 'natural' && !this.prepared) {
      const pos = this.pos;
      this.stallTimer = setTimeout(() => {
        if (this.state === 'buffering' && this.pos === pos && this.plan.engine === 'natural' && !this.prepared) {
          this.forcedSlow = true;
          this.replan();
        }
      }, this.playedAny ? 6000 : 20000); // the very first sentence includes model warm-up
    }
    this.on.state(s);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = s === 'playing' ? 'playing' : 'paused';
  }

  private replan() {
    const before = this.plan;
    this.plan = planVoice(this.mode, this.device, this.ctx());
    this.on.plan(this.plan);
    if (before.engine !== this.plan.engine || before.device !== this.plan.device || before.dtype !== this.plan.dtype) {
      if (before.engine !== this.plan.engine) this.on.notice(this.plan.reason);
      if (this.plan.engine === 'system' && !this.preparing) this.natural.unload();
      this.dropBuffer();
      if (this.state === 'playing' || this.state === 'buffering') this.restartCurrent();
    }
  }

  private restartCurrent() {
    this.stopOutput();
    this.play();
  }

  private stopOutput() {
    this.gen++;
    this.audio.pause();
    this.system.stop();
  }

  private dropBuffer() {
    for (const r of this.ready.values()) URL.revokeObjectURL(r.url);
    this.ready.clear();
    this.filling = false;
  }

  private playCurrent(g: number) {
    if (g !== this.gen) return;
    const item = this.items[this.pos];
    if (!item) {
      this.setState('idle');
      this.on.item(undefined, this.pos);
      return;
    }
    this.on.item(item, this.pos);
    this.updateMediaMetadata();
    if (this.plan.engine === 'system') {
      this.system.speak(item.speech, this.rate).then((r) => {
        if (r !== 'done' || g !== this.gen) return;
        setTimeout(() => g === this.gen && this.advance(), item.pauseMs / this.rate);
      });
      return;
    }
    const r = this.ready.get(item.key);
    if (r) {
      this.setState('playing');
      this.playedAny = true;
      this.audio.src = r.url;
      this.audio.playbackRate = this.rate;
      this.audio.play().catch((e) => {
        if (g === this.gen && (e as DOMException).name !== 'AbortError') this.on.notice('Tap play to start audio.');
      });
    } else {
      this.setState('buffering');
    }
    this.pump();
  }

  private advance() {
    if (this.state !== 'playing') return;
    this.pos++;
    this.persist();
    this.releaseBehind();
    this.playCurrent(this.gen);
  }

  /** Free audio already listened to (keep a couple for "back" taps). */
  private releaseBehind() {
    const keep = new Set(this.items.slice(Math.max(0, this.pos - 2)).map((i) => i.key));
    for (const [k, r] of this.ready) {
      if (!keep.has(k)) {
        URL.revokeObjectURL(r.url);
        this.ready.delete(k);
      }
    }
  }

  /** Synthesis loop: one sentence at a time, in bursts, only while listening. */
  private async pump() {
    if (this.pumping || this.plan.engine !== 'natural') return;
    this.pumping = true;
    try {
      while (this.state === 'playing' || this.state === 'buffering') {
        const durations = new Map([...this.ready].map(([k, v]) => [k, v.dur]));
        const order = this.items.map((i) => i.key);
        const { key, filling } = nextToPrepare({
          order,
          pos: this.pos,
          ready: durations,
          filling: this.filling,
          lookaheadSec: this.plan.lookaheadSec * this.rate,
          refillBelowSec: this.plan.refillBelowSec * this.rate,
          estimate: (k) => estimateSeconds(this.items.find((i) => i.key === k)?.speech ?? ''),
        });
        this.filling = filling;
        if (!key) break;
        const item = this.items.find((i) => i.key === key)!;
        const g = this.gen;
        const got = await this.prepare(item);
        if (!got) break;
        if (this.state === 'buffering' && this.items[this.pos]?.key === key && g === this.gen) this.playCurrent(g);
        if (this.plan.engine !== 'natural') break;
      }
    } finally {
      this.pumping = false;
    }
  }

  private async prepare(item: PlayItem): Promise<boolean> {
    try {
      let blob = await getAudio(item.key);
      let dur: number;
      if (blob) {
        dur = (blob.size - 44) / 2 / 24000;
      } else {
        const out = await this.natural.synth(item.speech, this.voiceId, item.pauseMs);
        blob = out.blob;
        dur = out.durationSec;
        this.rtf.add(out.synthMs, dur);
        putAudio(item.key, this.docId, blob).catch(() => {});
        if (this.mode === 'auto') this.replanIfSlow();
      }
      if (!this.ready.has(item.key)) this.ready.set(item.key, { url: URL.createObjectURL(blob), dur });
      return true;
    } catch (e) {
      if ((e as Error).message !== 'unloaded') this.on.notice(`Voice error: ${(e as Error).message}`);
      return false;
    }
  }

  private replanIfSlow() {
    if (this.rtf.value !== undefined && this.plan.engine === 'natural' && !this.prepared) this.replan();
  }

  // ---------------- prepare in advance ----------------

  get isPreparing(): boolean {
    return this.preparing;
  }

  /** Measured speed of live synthesis (seconds of work per second of audio), if known. */
  get speed(): number | undefined {
    return this.rtf.value;
  }

  /** How many of these sentences already have natural audio saved for the current voice. */
  countPrepared(list: { speech: string; pauseMs: number }[]): Promise<number> {
    return countAudio(list.map((x) => this.keyFor(x.speech, x.pauseMs)));
  }

  setPrepared(v: boolean): void {
    if (this.prepared === v) return;
    this.prepared = v;
    this.replan();
  }

  /**
   * Makes natural audio for every sentence ahead of time and saves it. Afterwards the document
   * plays instantly, offline, and with the screen locked, with no live work at all.
   */
  async prepareAll(
    list: { speech: string; pauseMs: number }[],
    onProgress: (done: number, total: number, etaSec?: number) => void,
    shouldStop: () => boolean,
  ): Promise<'done' | 'stopped' | 'error'> {
    if (this.preparing) return 'stopped';
    this.preparing = true;
    try {
      const { device, dtype } = naturalEngine(this.mode === 'saver' ? 'auto' : this.mode, this.device);
      await this.natural.load({ ...this.plan, engine: 'natural', device, dtype });
      let done = 0;
      let workSec = 0;
      let audioSec = 0;
      let leftChars = list.reduce((n, x) => n + x.speech.length, 0);
      for (const x of list) {
        if (shouldStop()) return 'stopped';
        const key = this.keyFor(x.speech, x.pauseMs);
        if (!(await getAudio(key))) {
          const out = await this.natural.synth(x.speech, this.voiceId, x.pauseMs);
          await putAudio(key, this.docId, out.blob);
          this.rtf.add(out.synthMs, out.durationSec);
          workSec += out.synthMs / 1000;
          audioSec += out.durationSec;
        }
        leftChars -= x.speech.length;
        done++;
        // Remaining time ≈ remaining speech (≈15 chars/s) × measured work per second of audio.
        const eta = audioSec > 3 ? (leftChars / 15) * (workSec / audioSec) : undefined;
        onProgress(done, list.length, eta);
      }
      this.setPrepared(true);
      return 'done';
    } catch (e) {
      if ((e as Error).message !== 'unloaded') this.on.notice(`Could not prepare audio: ${(e as Error).message}`);
      return 'error';
    } finally {
      this.preparing = false;
    }
  }

  private persist(now = false) {
    clearTimeout(this.saveTimer);
    const run = () => {
      const s = this.items[this.pos]?.sentence ?? this.items.slice(0, this.pos).reverse().find((i) => i.sentence !== undefined)?.sentence;
      if (this.docId && s !== undefined) saveProgress({ id: this.docId, sentence: s, total: this.totalSentences, updatedAt: Date.now() }).catch(() => {});
    };
    if (now) run();
    else this.saveTimer = setTimeout(run, 1500);
  }

  private setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (a: MediaSessionAction, h: MediaSessionActionHandler) => {
      try {
        ms.setActionHandler(a, h);
      } catch {
        /* unsupported action */
      }
    };
    set('play', () => this.play());
    set('pause', () => this.pause());
    set('previoustrack', () => this.skip(-1));
    set('nexttrack', () => this.skip(1));
    set('seekbackward', () => this.skip(-1));
    set('seekforward', () => this.skip(1));
  }

  private updateMediaMetadata() {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    const ms = navigator.mediaSession;
    if (ms.metadata?.title === this.title) return;
    ms.metadata = new MediaMetadata({
      title: this.title,
      artist: 'Voice Reader',
      artwork: [{ src: new URL('icons/icon-512.png', document.baseURI).href, sizes: '512x512', type: 'image/png' }],
    });
  }
}
