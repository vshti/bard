/** Two rooms, one book: real steps of two players whose clocks and starts differ. */
import { get, writable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTogether } from '../../src/app/together';
import type { LinkedDevice } from '../../src/app/links';
import type { Word } from '../../src/core/link/talk';
import type { IndexEntry } from '../../src/core/library/index';
import type { Book } from '../../src/core/types';
import type { PhoneAsk, PhoneSpeech } from '../../src/platform/types';

const BOOK = { id: 'B', title: 'Dune' } as Book;
const PARTS = [{ fileId: 'f1', durationMs: 600_000 }, { fileId: 'f2', durationMs: 600_000 }];

/** A player that needs `lagMs` until a jump or play is heard. */
function player(clockAheadMs: number, lagMs: number) {
  let at = 0, since = Date.now(), plays = false, rate = 1, book: string | undefined;
  const hearers = new Set<(s: PhoneSpeech) => void>();
  const ms = () => at + (plays ? Math.max(0, Date.now() - since) * rate : 0);
  const say = (): PhoneSpeech => {
    const all = ms();
    const second = all >= PARTS[0].durationMs;
    return { v: 1, book, file: second ? 'f2' : 'f1', ms: all - (second ? PARTS[0].durationMs : 0), rate: 1, plays, sounds: plays && Date.now() >= since, at: Date.now() + clockAheadMs };
  };
  const tell = () => hearers.forEach((cb) => cb(say()));
  setInterval(tell, 1000);
  const go = (to: number, on: boolean) => {
    at = to;
    since = Date.now() + lagMs;
    plays = on;
    tell();
  };
  return {
    ms, say, go, plays: () => plays, rate: () => rate,
    open: (id: string, to: number) => ((book = id), go(to, false)),
    setRate: (r: number) => ((at = ms()), (since = Math.max(since, Date.now())), (rate = r)),
    ask: vi.fn(async (what: PhoneAsk) => {
      if (what.do === 'pause') go(ms(), false);
      else if (what.do === 'play') go(ms(), true);
      else go(what.ms + (what.file === 'f2' ? PARTS[0].durationMs : 0), plays);
      return { ok: true, said: say() };
    }),
    hear: (cb: (s: PhoneSpeech) => void) => (hearers.add(cb), cb(say()), () => void hearers.delete(cb)),
  };
}

function make({ ahead = 40_000, lag = 300 } = {}) {
  const pc = player(ahead, 50);
  const pad = player(0, lag);
  pc.open('B', 100_000);
  pc.go(100_000, true);
  let hear: (id: string, w: Word) => void = () => {};
  let isCut = false;
  const later = (w: Word) => void setTimeout(() => !isCut && hear('pc', w), 4);
  pc.hear((said) => later({ t: 'said', said }));
  const beGuest = vi.fn();
  const delayMs = writable(0);
  const together = createTogether({
    links: {
      devices: writable<LinkedDevice[]>([]),
      send: (_id, w) => (w.t === 'time' && setTimeout(() => later({ t: 'timeIs', n: w.n, at: Date.now() + ahead }), 4), true),
      onWord: (cb) => ((hear = cb), () => (hear = () => {})),
      ask: vi.fn(async (_id, what) => pc.ask(what)),
    },
    teller: pad,
    library: writable({ version: 1, books: { B: BOOK } } as never),
    entry: () => ({ parts: PARTS }) as unknown as IndexEntry,
    open: async (book, at) => (pad.open(book.id, at.bookPositionMs), { kind: 'ok' }),
    play: async () => pad.go(pad.ms(), true),
    hurry: (r) => (pad.setRate(r ?? 1), true),
    beGuest,
    delayMs,
  });
  const start = async () => {
    const started = together.start({ device: { id: 'pc', name: 'PC', eInk: false, said: pc.say(), heardAt: 0 }, book: BOOK });
    await vi.advanceTimersByTimeAsync(20);
    await started;
  };
  return { pc, pad, together, start, beGuest, delayMs, apart: () => pc.ms() - pad.ms(), cut: () => (isCut = true) };
}

describe('the same book in two rooms', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('comes in step, whatever the clocks say, and stays it', async () => {
    const t = make();
    await t.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(Math.abs(t.apart())).toBeLessThan(45);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(Math.abs(t.apart())).toBeLessThan(45);
    expect(t.pad.rate()).toBe(1);
    expect(Math.abs(get(t.together.state)!.apartMs!)).toBeLessThan(45);
  });

  it('jumps when it is far off, and learns how long that takes', async () => {
    const t = make({ lag: 900 });
    await t.start();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(Math.abs(t.apart())).toBeLessThan(45);
    t.pc.go(650_000, true); // another file
    await vi.advanceTimersByTimeAsync(20_000);
    expect(Math.abs(t.apart())).toBeLessThan(45);
  });

  it('plays ahead where the sound comes late', async () => {
    const t = make();
    t.delayMs.set(200);
    await t.start();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(Math.abs(t.apart() + 200)).toBeLessThan(45);
  });

  it('pauses, plays and jumps in both rooms, from either', async () => {
    const t = make();
    await t.start();
    await vi.advanceTimersByTimeAsync(10_000);
    await t.pc.ask({ do: 'pause' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.pad.plays()).toBe(false);
    t.pad.go(t.pad.ms(), true); // the listener, here
    await vi.advanceTimersByTimeAsync(5_000);
    expect([t.pc.plays(), t.pad.plays()]).toEqual([true, true]);
    t.pad.go(300_000, true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(t.pc.ms()).toBeGreaterThan(300_000);
    expect(Math.abs(t.apart())).toBeLessThan(45);
    t.pad.go(t.pad.ms(), false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect([t.pc.plays(), t.pad.plays()]).toEqual([false, false]);
  });

  it('stops here alone, and keeps no place until it plays by itself', async () => {
    const t = make();
    await t.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.beGuest.mock.calls).toEqual([[true]]);
    await t.together.end();
    await vi.advanceTimersByTimeAsync(5_000);
    expect([t.pc.plays(), t.pad.plays()]).toEqual([true, false]);
    expect(t.beGuest.mock.calls).toEqual([[true]]);
    t.pad.go(t.pad.ms(), true);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.beGuest).toHaveBeenLastCalledWith(false);
    expect(t.pc.ask).not.toHaveBeenCalled();
  });

  it('goes on alone when the other is gone', async () => {
    const t = make();
    await t.start();
    await vi.advanceTimersByTimeAsync(5_000);
    t.cut();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(get(t.together.state)).not.toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(get(t.together.state)).toBeNull();
    expect(t.pad.plays()).toBe(true);
    expect(t.beGuest).toHaveBeenLastCalledWith(false);
  });
});
