/** The native part of the Android app, as the screens see it. The only import of Capacitor. */
import { registerPlugin } from '@capacitor/core';
import type { FilePlace } from '../../core/sync/place';
import type { ProgressRecord } from '../../core/sync/records';

/** A place to go to. `n` counts the choices made on this phone: it only goes up, and is in local storage. */
export interface ChosenPlace extends FilePlace {
  n: number;
}

/** What the native part needs to go on alone with a book. `Handoff.kt` has the same names. */
export interface Handoff {
  v: 1;
  device: { id: string; name: string };
  book: {
    id: string;
    title: string;
    author: string;
    /** False when any length is a guess. */
    read: boolean;
    parts: { fileId: string; durationMs: number }[];
    chapters: { title: string; startMs: number; endMs: number }[];
  };
  /** The engine's local copy. */
  record: ProgressRecord | null;
  /** The Drive version the next write builds on. */
  base: string | null;
  /** `record` holds something Drive lacks. */
  unsent: boolean;
  /** A question about the place is unanswered: nothing is sent. */
  question: boolean;
  /**
   * A place that is stored, or just chosen by the user, and that the player was
   * not moved to yet; null at any other time, also when `record` is behind the
   * player. Until it is followed, `live` still says where the player really is.
   *
   * The native part follows it once (ruling R16). It keeps one number on disk
   * for all books, `done`: the highest `n` it followed or that became void.
   * That stays past `returned`, a new hand-off and a restart; without a stored
   * number it is 0. No clock is asked.
   *
   * - `n > done`: before it plays, or at once if sound plays when it takes the
   *   place over, it loads that place and sets `done = n`, on disk before the
   *   sound. It saves nothing for the place it leaves. This comes before its
   *   own look in Drive on Play.
   * - `n <= done`: it does as if `goTo` were null. So a hand-off that comes
   *   twice, or late, takes nobody back.
   * - Void, so `done = n` without going there: the player is loaded or sought
   *   by anyone else after this hand-off (the screens, a headset), or a
   *   hand-off with another `n` or none takes its place.
   *
   * With no `goTo` to follow, and nothing loaded, or paused in files that are
   * not those of `book` (Bard was opening it), Play loads `book` at the last
   * place it saved of it (`kept`, else `known`), else at `record`, else at the
   * start.
   */
  goTo: ChosenPlace | null;
  /**
   * The latest time of listening known for this book, whoever's; null when
   * there is none. Every `listenedAt` this phone writes is later than every
   * time it knows for the book, on either side (ruling R17), as its clock can
   * be set back. So the native part writes the latest of: now, this + 1 ms, the
   * `listenedAt` of every record it read in Drive since + 1 ms, and its own
   * last one + 1 ms. It keeps that latest time on disk, per book, until a new
   * hand-off of the book brings one that is as late or later. The screens do
   * the same, and count what `takeBack` gave them.
   */
  latestAt: string | null;
  speed: number;
  sleep: { kind: 'minutes'; endsAtMs: number } | { kind: 'endOfChapter' } | null;
  settings: {
    skipBackMs: number;
    skipForwardMs: number;
    skipSilence: boolean;
    volumeBoost: boolean;
    followLastPosition: boolean;
    resumeAfterCall: boolean;
    pauseOnUnplug: boolean;
  };
}

/** A place listened to natively. */
export interface KeptPlace extends FilePlace {
  speed: number;
  finished: boolean;
  listenedAt: string;
  /** The Drive version it was listened on top of. */
  base: string | null;
}

/**
 * What the native part gives back. It repeats this until told that it was
 * taken. `known` and `kept` hold every place it saved, also that of a player
 * which is paused now.
 */
export interface NativeReturn {
  bookId: string;
  /** Last written, or moved to, natively. */
  known: { record: ProgressRecord; version: string } | null;
  /** Not in Drive yet. */
  kept: KeptPlace | null;
  moved: { from: KeptPlace | null; toMs: number; deviceName: string } | null;
  /** The player as it is now; null when it has nothing loaded. */
  live: {
    /** The loaded files, in order: `partIndex` counts in this list, not in what the library holds by now. */
    fileIds: string[];
    partIndex: number;
    offsetMs: number;
    playing: boolean;
    speed: number;
    finished: boolean;
    sleep: Handoff['sleep'];
    pausedAtMs: number | null;
    lookedAtMs: number | null;
  } | null;
}

/**
 * The native part's side of the hand-over (`handover.ts` is the other). Calls
 * and events keep their order: an event sent before an answer arrives before it.
 *
 * It owns the place from its own start until `returned`, and again from `leave`
 * or 15 s after Bard left the screen. As the owner it saves on the phone; what
 * it saves must be of the book in the last hand-off, so it compares the loaded files.
 */
export interface BardNative {
  /**
   * Replaces what it goes on from. Resolves once that is on disk. Ignored while
   * the native part owns the place. A place kept earlier and not yet
   * acknowledged by `returned` stays, for its own book.
   */
  putHandoff(handoff: Handoff): Promise<void>;
  /** The screens are done, so it needn't wait the 15 s. Means nothing when Bard is on screen again. */
  leave(): Promise<void>;
  /**
   * Whether the screens own the place, so may save and send it. Asked before
   * every player command too, so it must be quick and wait for nothing.
   */
  mayWrite(): Promise<boolean>;
  /**
   * Stops sending, and gives what it has; `place` is null without a book. It
   * stays the owner and goes on saving on the phone until `returned`. Rejects
   * while Bard is not on screen.
   */
  takeBack(): Promise<{ id: number; place: NativeReturn | null }>;
  /** What `takeBack` gave as `id` is stored: it may go, and only that. The screens own the place, if Bard is still on screen. */
  returned(id: number): Promise<void>;
  /** Stops the sound, and saves its place as the owner. */
  pause(): Promise<void>;
  /** Android shows Bard, or no longer does; `atMs` is when, as the event can come late. Returns the way to stop. */
  onScreen(cb: (e: { shown: boolean; atMs: number }) => void): () => void;
}

export interface BardPlugin {
  /**
   * `force` replaces a token Drive refused. Rejects with code `needs-ui` (sign
   * in again) or `network` (try later). Keep the token in memory only.
   */
  getToken(options: { force: boolean }): Promise<{ token: string }>;
  /** Shows Google's screen when it is needed; `granted` is false when it was closed or access is missing. */
  signIn(): Promise<{ granted: boolean }>;
  signOut(): Promise<void>;
}

export const Bard = registerPlugin<BardPlugin>('Bard');

export { registerPlugin };
