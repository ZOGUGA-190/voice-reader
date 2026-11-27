/**
 * Burst-then-sleep buffering. Instead of synthesizing continuously (CPU never sleeps) or
 * everything up front (wasted work if the listener stops), fill up to `lookaheadSec`,
 * then do nothing until the prepared audio drops below `refillBelowSec`.
 */
export interface BufferState {
  /** Keys of items in play order. */
  order: string[];
  pos: number;
  /** Duration (sec) of items already prepared. */
  ready: Map<string, number>;
  filling: boolean;
  lookaheadSec: number;
  refillBelowSec: number;
  /** Rough duration estimate for unprepared items, from text length. */
  estimate: (key: string) => number;
}

export function bufferedAheadSec(s: Pick<BufferState, 'order' | 'pos' | 'ready'>): number {
  let t = 0;
  for (let i = s.pos; i < s.order.length; i++) {
    const d = s.ready.get(s.order[i]);
    if (d === undefined) break; // only contiguous audio counts — a gap means a stall
    t += d;
  }
  return t;
}

/** Returns the next item to prepare (or null to sleep), plus the updated filling flag. */
export function nextToPrepare(s: BufferState): { key: string | null; filling: boolean } {
  if (s.pos >= s.order.length) return { key: null, filling: false };
  const ahead = bufferedAheadSec(s);
  // The item playing now must always be ready, whatever the thresholds say.
  const currentMissing = !s.ready.has(s.order[s.pos]);
  let filling = s.filling || ahead < s.refillBelowSec || currentMissing;
  if (ahead >= s.lookaheadSec && !currentMissing) filling = false;
  if (!filling) return { key: null, filling };
  for (let i = s.pos; i < s.order.length; i++) {
    if (!s.ready.has(s.order[i])) return { key: s.order[i], filling };
  }
  return { key: null, filling: false };
}

/** ~15 characters per second of speech at normal speed. */
export const estimateSeconds = (text: string) => Math.max(0.6, text.length / 15);
