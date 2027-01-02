/**
 * Makes stretches of the pages that were open (plan 8). Pure. A page counts when it was open for about as long as a very
 * fast reader needs, and for no longer than a slow one does. Places are units of the whole text.
 */

import { PAGE_UNITS } from '../reading/units';

/** `voice`: the narrator speaks, so this is listening. `hidden`: nobody can see the page. */
export type Rest = 'voice' | 'hidden';

export interface PageRead {
  book: string;
  from: number;
  to: number;
  /** When it was opened, in ms since 1970. */
  at: number;
  tookMs: number;
}

/** For one character. About 1200 words a minute: whoever turns sooner is on the way somewhere. */
const LEAST_MS = 1000 / 120;
/** When no page was turned after it, nobody knows how far they were: about 400 words a minute. */
const LEAST_AT_END_MS = 1000 / 40;
/** About 50 words a minute: whoever needs longer has put the book down. */
const MOST_MS = 1000 / 5;
const MOST_FOR_LITTLE_MS = 60_000;

const mostFor = (units: number): number => Math.max(MOST_FOR_LITTLE_MS, units * MOST_MS);

export class ReadRecorder {
  private from = 0;
  private to = 0;
  /** When the clock was read last; null while it stands. */
  private seen: number | null = null;
  private rests = new Set<Rest>();
  private at = 0;
  /** Counted here, and not given yet. */
  private took = 0;
  /** What the page was open for in all. */
  private open = 0;
  private left = 0;
  /** It was given as read already: more time on it counts, however little. */
  private isGiven = false;
  /** The voice has spoken up to here: on the page that holds it, only the rest is there to be read. */
  private heardTo = 0;
  /** The voice has stopped, and no page was turned since. That may be a pause, and nobody reads. */
  private isPause = false;

  constructor(private readonly book: string, private readonly give: (page: PageRead) => void) {}

  /** The voice had this book before the page opened, and stands there. */
  heardUpTo(unit: number): void {
    this.heardTo = unit;
  }

  /** `isStep`: the reader went there. Otherwise the same place shows at another size, or the page follows the voice. */
  show(from: number, to: number, nowMs: number, isStep: boolean): void {
    const was = { from: this.from, to: this.to };
    if (from === was.from && to === was.to) return;
    if (!isStep || this.rests.size > 0 || was.to <= was.from) {
      const isNew = to <= was.from || from >= was.to;
      if (isNew) this.fresh(from, to, nowMs);
      else Object.assign(this, { from, to });
      return;
    }
    this.tick(nowMs);
    const isOn = from > was.from && from < was.to; // scrolled: the rest of it shows still
    const isBack = from <= was.from && to > was.from;
    const stays = isOn ? (was.to - from) / (was.to - was.from) : isBack ? (to - was.from) / (was.to - was.from) : 0;
    // Whoever goes on to the next page has read this one. A look elsewhere after the voice stopped says nothing of it.
    if (!isBack && from - was.to <= PAGE_UNITS) this.isPause = false;
    if (!isBack && !this.isPause) this.settle(was.from, isOn ? from : was.to, LEAST_MS);
    if (stays === 0) {
      this.isPause = false;
      return this.fresh(from, to, nowMs);
    }
    Object.assign(this, { from, to, isGiven: false, open: this.open * Math.min(1, stays) });
    this.left = Math.max(this.left, mostFor(to - from));
  }

  /** The clock stands for as long as there is any reason for it. `heardTo`: where the voice stopped. */
  rest(why: Rest, isOn: boolean, nowMs: number, heardTo = 0): void {
    if (this.rests.has(why) === isOn) return;
    this.tick(nowMs);
    if (isOn) {
      if (this.isPause) this.fresh(this.from, this.to, nowMs);
      else this.settle(this.from, this.to, LEAST_AT_END_MS);
      this.rests.add(why);
      this.seen = null;
      return;
    }
    this.rests.delete(why);
    // Where the voice stopped is a new start.
    if (why === 'voice') {
      Object.assign(this, { heardTo, isPause: true });
      this.fresh(this.from, this.to, nowMs);
    }
    if (this.rests.size === 0) {
      this.seen = nowMs;
      if (this.took === 0) this.at = nowMs;
    }
  }

  /** The page was only looked at: whatever it was open for doesn't count. */
  forget(nowMs: number): void {
    this.fresh(0, 0, nowMs);
  }

  close(nowMs: number): void {
    this.tick(nowMs);
    if (!this.isPause) this.settle(this.from, this.to, LEAST_AT_END_MS);
    this.fresh(0, 0, nowMs);
    this.seen = null;
  }

  private fresh(from: number, to: number, nowMs: number): void {
    Object.assign(this, { from, to, at: nowMs, took: 0, open: 0, left: mostFor(to - this.startOf(from, to)), isGiven: false });
    this.seen = this.rests.size > 0 ? null : nowMs;
  }

  private startOf(from: number, to: number): number {
    return this.heardTo > from && this.heardTo <= to ? this.heardTo : from;
  }

  private tick(nowMs: number): void {
    if (this.seen === null) return;
    const passed = Math.min(Math.max(0, nowMs - this.seen), this.left);
    this.seen = nowMs;
    this.left -= passed;
    this.took += passed;
    this.open += passed;
  }

  private settle(start: number, to: number, least: number): void {
    const from = this.startOf(start, this.to);
    if (to <= from || this.took <= 0) return;
    if (!this.isGiven && this.open < (to - from) * least) return;
    this.give({ book: this.book, from: Math.round(from), to: Math.round(to), at: this.at, tookMs: this.took });
    this.at += this.took;
    this.took = 0;
    this.isGiven = true;
  }
}
