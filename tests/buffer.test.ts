import { describe, expect, it } from 'vitest';
import { bufferedAheadSec, nextToPrepare, type BufferState } from '../src/player/buffer';

const make = (n: number, over: Partial<BufferState> = {}): BufferState => ({
  order: Array.from({ length: n }, (_, i) => `k${i}`),
  pos: 0,
  ready: new Map(),
  filling: false,
  lookaheadSec: 30,
  refillBelowSec: 10,
  estimate: () => 5,
  ...over,
});

/** Simulates listening: each prepared item lasts 5 s. Returns when synthesis happened. */
function simulate(n: number) {
  const s = make(n);
  const workAt: number[] = [];
  for (let t = 0; s.pos < n; t++) {
    // Listener advances one item every "tick" once it's ready.
    const r = nextToPrepare(s);
    s.filling = r.filling;
    if (r.key) {
      s.ready.set(r.key, 5);
      workAt.push(t);
      continue; // synthesis takes this tick
    }
    s.pos++;
  }
  return workAt;
}

describe('burst buffering', () => {
  it('always prepares the current item first', () => {
    expect(nextToPrepare(make(10)).key).toBe('k0');
  });

  it('fills up to the lookahead, then sleeps', () => {
    const s = make(20);
    for (let i = 0; i < 6; i++) s.ready.set(`k${i}`, 5); // 30 s ready
    expect(nextToPrepare({ ...s, filling: true })).toEqual({ key: null, filling: false });
  });

  it('stays asleep until the buffer drops below the refill mark', () => {
    const s = make(20, { pos: 2 });
    for (let i = 0; i < 6; i++) s.ready.set(`k${i}`, 5); // 20 s ahead of pos 2
    expect(nextToPrepare(s).key).toBeNull();
    s.pos = 4; // 10 s ahead — still not below
    expect(nextToPrepare(s).key).toBeNull();
    s.pos = 5; // 5 s ahead — wake up and fill
    expect(nextToPrepare(s)).toEqual({ key: 'k6', filling: true });
  });

  it('counts only audio that can play without a gap', () => {
    const s = make(10);
    s.ready.set('k0', 5);
    s.ready.set('k2', 5);
    expect(bufferedAheadSec(s)).toBe(5);
  });

  it('works in bursts instead of continuously', () => {
    const work = simulate(40);
    expect(work.length).toBe(40); // each item synthesized exactly once
    // Count separate bursts of back-to-back work: far fewer bursts than items means the CPU gets to sleep.
    const bursts = work.filter((t, i) => i === 0 || t !== work[i - 1] + 1).length;
    expect(bursts).toBeLessThanOrEqual(10);
    expect(bursts).toBeGreaterThan(1);
  });
});
