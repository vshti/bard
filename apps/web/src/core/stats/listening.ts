/**
 * Makes stretches of what a player reports (plan 8). Pure. The Android part does the same while Bard is off the screen
 * (`HeardLog.kt`), and both are tested with `tests/fixtures/heard.json`.
 */

/** Where the sound is: a file of the book, and the time in it. */
export interface SoundAt {
  book: string;
  file: string;
  ms: number;
  speed: number;
}

export interface Heard {
  book: string;
  file: string;
  fromMs: number;
  toMs: number;
  /** When it began, in ms since 1970. */
  at: number;
  /** Real time. */
  tookMs: number;
  speed: number;
}

/** A long stretch is given away in pieces, so that little is lost when the device ends Bard. */
export const PIECE_MS = 60_000;
/** Less is no listening: a tap on Play and Pause, or a stop on the way through a book. */
const LEAST_MS = 3_000;
/** The fastest a voice goes, also with the silences left out. */
const FASTEST = 4;
/** Reports come late, and a sound can step back a little. */
const SLACK_MS = 2_000;
const BACK_MS = 500;

export class ListenRecorder {
  private now: Heard | null = null;
  /** When the last report came. */
  private last = 0;
  /** What is going on is the rest of a stretch, so even a moment of it counts. */
  private isRest = false;

  constructor(private readonly give: (heard: Heard) => void) {}

  /** `at`: where the sound is at this moment; null when there is none. */
  report(at: SoundAt | null, nowMs: number): void {
    const cur = this.now;
    if (cur && at && at.book === cur.book && at.file === cur.file) {
      const passed = Math.max(0, nowMs - this.last);
      const moved = at.ms - cur.toMs;
      if (moved >= -BACK_MS && moved <= passed * FASTEST + SLACK_MS) {
        // Time without sound is no listening: a page that slept, or a wait for the network.
        cur.tookMs += Math.min(passed, Math.max(0, moved) / at.speed + (moved > 0 ? BACK_MS : 0));
        cur.toMs = Math.max(cur.toMs, at.ms);
        cur.speed = at.speed;
        this.last = nowMs;
        if (cur.tookMs < PIECE_MS) return;
        this.end();
        this.begin(at, nowMs, true);
        return;
      }
    }
    this.end();
    if (at) this.begin(at, nowMs, false);
  }

  /** Gives what there is so far, and goes on. */
  cut(nowMs: number): void {
    const cur = this.now;
    if (!cur || cur.tookMs < LEAST_MS) return;
    this.end();
    this.begin({ book: cur.book, file: cur.file, ms: cur.toMs, speed: cur.speed }, this.last || nowMs, true);
  }

  private begin(at: SoundAt, nowMs: number, isRest: boolean): void {
    this.now = { book: at.book, file: at.file, fromMs: at.ms, toMs: at.ms, at: nowMs, tookMs: 0, speed: at.speed };
    this.last = nowMs;
    this.isRest = isRest;
  }

  private end(): void {
    const cur = this.now;
    this.now = null;
    if (!cur || cur.toMs <= cur.fromMs || (cur.tookMs < LEAST_MS && !this.isRest)) return;
    // A finger was held on the player for double speed, which nobody says.
    const seen = (cur.toMs - cur.fromMs) / cur.tookMs;
    const speed = cur.tookMs >= LEAST_MS && Math.abs(seen / cur.speed - 1) > 0.1 ? Math.min(seen, FASTEST) : cur.speed;
    this.give({ ...cur, fromMs: Math.round(cur.fromMs), toMs: Math.round(cur.toMs), tookMs: Math.round(cur.tookMs), speed: Math.round(speed * 100) / 100 });
  }
}
