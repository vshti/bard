/**
 * "Moved to 3:10:00 from iPad" (plan 1.5 Task 2): the last automatic move,
 * until it is undone, closed, or 15 s of playback have passed.
 */
import type { Readable } from 'svelte/store';
import type { ConflictEntry } from '../sync/records';

/** How much playing time (not waiting time) the notice stays for. */
export const SHOW_WHILE_PLAYING_MS = 15_000;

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
  private visible = true;
  private leftMs = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAtMs = 0;

  /** `stepMs`: count in steps, none for more than that, so a page that was stopped does not count that time. */
  constructor(
    private readonly now: () => number,
    private readonly stepMs = Infinity,
  ) {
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

  /** How long the bar was shown while playing, up to the last step. */
  get shownMs(): number {
    return SHOW_WHILE_PLAYING_MS - this.leftMs;
  }

  /** `shownMs`: how long it was shown before, in a page that ended. */
  set(move: PositionMove | null, shownMs = 0): void {
    if (this.move === move) return;
    this.stop();
    this.move = move;
    this.leftMs = Math.max(0, SHOW_WHILE_PLAYING_MS - shownMs);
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

  /** Plan 3.1: nor off the screen. */
  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (visible) this.start();
    else this.stop();
  }

  private start(): void {
    if (!this.move || !this.playing || !this.visible || this.timer !== null) return;
    this.startedAtMs = this.now();
    const step = Math.min(this.leftMs, this.stepMs);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.leftMs -= step;
      if (this.leftMs > 0) this.start();
      else this.set(null);
    }, step);
  }

  private stop(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
    const elapsed = Math.min(this.stepMs, Math.max(0, this.now() - this.startedAtMs));
    this.leftMs = Math.max(0, this.leftMs - elapsed);
  }
}
