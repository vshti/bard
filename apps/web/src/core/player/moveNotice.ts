/**
 * "Moved to 3:10:00 from iPad" (plan 1.5 Task 2): the last automatic move,
 * until it is undone, closed, or 15 s of playback have passed.
 */
import type { Readable } from 'svelte/store';
import type { ConflictEntry } from '../sync/records';

/** How much playing time (not waiting time) the notice stays for. */
const SHOW_WHILE_PLAYING_MS = 15_000;

/** What the bar shows, and where Undo goes. */
export interface PositionMove {
  bookId: string;
  toMs: number;
  deviceName: string;
  /** Null when there is nothing to undo. */
  previous: ConflictEntry | null;
  /**
   * Plan 1.6.1: the file of the place isn't in the book, so `toMs` is only
   * about the same place. 'unknown': Drive could not be asked for the files.
   */
  missing?: 'gone' | 'unknown';
  /** Plan 3.1: the user chose `previous`, but Bard left the screen before the player went there. */
  cut?: true;
}

export class MoveNotice {
  readonly store: Readable<PositionMove | null>;
  private readonly subs = new Set<(m: PositionMove | null) => void>();
  private move: PositionMove | null = null;
  private playing = false;
  private leftMs = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAtMs = 0;

  constructor(private readonly now: () => number) {
    this.store = {
      subscribe: (run) => {
        this.subs.add(run);
        run(this.move);
        return () => {
          this.subs.delete(run);
        };
      },
    };
  }

  get current(): PositionMove | null {
    return this.move;
  }

  set(move: PositionMove | null): void {
    if (this.move === move) return;
    this.stop();
    this.move = move;
    this.leftMs = SHOW_WHILE_PLAYING_MS;
    this.start();
    for (const run of [...this.subs]) run(move);
  }

  /** The time left runs only while the book plays. */
  setPlaying(playing: boolean): void {
    if (this.playing === playing) return;
    this.playing = playing;
    if (playing) this.start();
    else this.stop();
  }

  private start(): void {
    if (!this.move || !this.playing || this.timer !== null) return;
    this.startedAtMs = this.now();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.set(null);
    }, this.leftMs);
  }

  private stop(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.leftMs = Math.max(0, this.leftMs - Math.max(0, this.now() - this.startedAtMs));
  }
}
