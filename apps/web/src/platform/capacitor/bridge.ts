/** The native part of the Android app, as the screens see it. The only import of Capacitor. */
import { registerPlugin } from '@capacitor/core';
import type { FilePlace } from '../../core/sync/place';
import type { ProgressRecord } from '../../core/sync/records';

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

/** What the native part gives back. It repeats this until told that it was taken. */
export interface NativeReturn {
  bookId: string;
  /** Last written, or moved to, natively. */
  known: { record: ProgressRecord; version: string } | null;
  /** Not in Drive yet. */
  kept: KeptPlace | null;
  moved: { from: KeptPlace | null; toMs: number; deviceName: string } | null;
  live: {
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
