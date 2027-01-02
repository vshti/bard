/**
 * Plan 9: counts what is listened to and read, on this device, and keeps the list in step with Drive. What it doesn't
 * see is no harm: it must never hold up the player, the reader or a place.
 */
import { writable, type Readable } from 'svelte/store';
import type { ControllerState, PlayerController } from '../core/player/controller';
import type { IndexEntry } from '../core/library/index';
import type { Narration } from '../core/reading/narration';
import { heardText, heardUnit } from '../core/stats/heardText';
import { ListenRecorder, type Heard } from '../core/stats/listening';
import { ReadRecorder } from '../core/stats/reading';
import { StatsStore } from '../core/stats/statsStore';
import type { BookFacts, Stretch } from '../core/stats/stretch';
import { UNIT_MS } from '../core/reading/units';
import type { FilePlace } from '../core/sync/place';
import type { AppDataStore } from '../core/sync/syncEngine';
import { isEbook, type Book } from '../core/types';
import type { KeyValueStore } from '../platform/types';

/** What the native part of an app heard while the page was away. */
export interface HeardElsewhere {
  /** Gives all it has, and keeps it until `drop`. */
  take(): Promise<{ heard: Heard[]; upTo: number }>;
  drop(upTo: number): Promise<void>;
  onBack(cb: () => void): () => void;
}

/** The page of the ebook that is open. Places are units of the whole text. */
export interface PageCount {
  /** `isStep`: the reader went there, and neither the voice nor another size of the text did. */
  shown(from: number, to: number, isStep: boolean): void;
  /** The narrator speaks this book: then it is listening. `upTo`: where the sentence begins that was spoken last. */
  spoken(isOn: boolean, upTo?: number): void;
  /** The page that shows was only looked at. */
  forget(): void;
  close(): void;
}

export interface Stats {
  store: StatsStore;
  /** Counts the changes, for the screens. */
  changes: Readable<number>;
  /** The reader shows this book. */
  open(bookId: string): PageCount;
  /** Lists what is going on up to now, also what the native part heard. */
  settle(): Promise<void>;
  /** Puts away what is going on, and sends it. */
  leave(): Promise<void>;
  sync(): Promise<void>;
  sleptThrough(bookId: string, from: FilePlace, to: FilePlace, isUndone: boolean): void;
  finished(bookId: string): void;
  /** Before the account goes. */
  signOut(): Promise<void>;
  stop(): void;
}

export interface StatsDeps {
  controller: Pick<PlayerController, 'exactly'>;
  state: Readable<ControllerState | null>;
  local: KeyValueStore;
  remote: AppDataStore;
  deviceId: string;
  now?: () => Date;
  isOn(): boolean;
  hasDrive(): boolean;
  book(bookId: string): Book | undefined;
  entry(bookId: string): IndexEntry | undefined;
  heard(bookId: string): Narration | undefined;
  narrationOf(bookId: string): Promise<Narration>;
  /** Android: the native part has the place, so it counts. */
  isAway?(): boolean;
  elsewhere?: HeardElsewhere;
}

/** What came from the native part, and couldn't be told in the book yet. */
const WAITING = 'bard-stats/waiting';
/** So old, its book won't come back. */
const WAITS_MS = 60 * 86_400_000;
/** After a pause, in case it goes on. */
const SEND_AFTER_MS = 5_000;

const seconds = (ms: number): number => Math.round(ms / 1000);

export function createStats(deps: StatsDeps): Stats {
  const { controller } = deps;
  const store = new StatsStore({ remote: deps.remote, local: deps.local, deviceId: deps.deviceId, now: deps.now });
  const changes = writable(0);
  const stopChanges = store.onChange(() => changes.update((n) => n + 1));
  const nowMs = (): number => (deps.now?.() ?? new Date()).getTime();
  const isHidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';

  function factsOf(bookId: string): BookFacts | null {
    const book = deps.book(bookId);
    const entry = deps.entry(bookId);
    if (!book) return null;
    const title = (!isEbook(book) && entry?.meta?.title) || book.title;
    if (isEbook(book)) return { kind: 't', length: Math.round((entry?.ebook?.textMs ?? 0) / UNIT_MS), title };
    return { kind: 'a', length: seconds((entry?.parts ?? []).reduce((sum, p) => sum + p.durationMs, 0)), title };
  }

  // ---- to the list

  let storing: Promise<void> = Promise.resolve();
  let isUnsent = false;
  function put(rows: Stretch[]): Promise<void> {
    if (rows.length === 0) return storing;
    isUnsent = true;
    const facts = Object.fromEntries([...new Set(rows.map((r) => r.book))].flatMap((id) => {
      const known = factsOf(id);
      return known ? [[id, known]] : [];
    }));
    return (storing = storing.then(() => store.add(rows, facts)).catch((e: unknown) => console.warn('bard statistics: could not store:', e)));
  }

  /** Null while the book, or its narration, isn't known here. */
  function rowsOf(h: Heard, narration: Narration | undefined): Stretch[] | null {
    const book = deps.book(h.book);
    const parts = narration?.parts.parts ?? deps.entry(h.book)?.parts;
    const file = parts?.findIndex((p) => p.fileId === h.file) ?? -1;
    if (!book || file < 0 || (isEbook(book) && !narration)) return null;
    const row = (from: number, to: number, share: number, at: number): Stretch => ({
      book: h.book, way: 'L', from, to, at: seconds(at), secs: Math.max(1, seconds(h.tookMs * share)), speed: h.speed,
    });
    if (narration) {
      let at = h.at;
      return heardText(narration, file, h.fromMs, h.toMs).map(({ from, to, share }) => {
        const r = row(from, to, share, at);
        at += h.tookMs * share;
        return r;
      });
    }
    const before = parts!.slice(0, file).reduce((sum, p) => sum + p.durationMs, 0);
    return [row(seconds(before + h.fromMs), seconds(before + h.toMs), 1, h.at)];
  }

  // ---- listening

  const listening = new ListenRecorder((h) => {
    if (deps.isOn()) void put(rowsOf(h, deps.heard(h.book)) ?? []);
  });
  let sending: ReturnType<typeof setTimeout> | undefined;
  function sendSoon(): void {
    clearTimeout(sending);
    sending = setTimeout(() => void sync(), SEND_AFTER_MS);
  }

  /** Where the player stands in this book; null when it has another one, or its narration isn't known yet. */
  let inPlayer: string | null = null;
  function standsAt(bookId: string): number | null {
    const n = deps.heard(bookId);
    if (!n || inPlayer !== bookId) return null;
    const { partIndex, offsetMs } = controller.exactly();
    return heardUnit(n, partIndex, offsetMs);
  }

  /** The book that played at the last report. */
  let wasPlaying: string | null = null;
  const stopWatching = deps.state.subscribe((s) => {
    const book = (inPlayer = s?.bookId ?? null);
    // Android: from the moment Bard leaves the screen the native part counts.
    const isOurs = book !== null && (s!.playing || book === wasPlaying) && !(deps.isAway && (isHidden() || deps.isAway()));
    const plays = isOurs && s!.playing;
    // Once more as it stops: since the last report it may have played on for a second.
    if (isOurs) {
      const { partIndex, offsetMs } = controller.exactly();
      const parts = deps.heard(book)?.parts.parts ?? deps.entry(book)?.parts;
      const file = parts?.[partIndex]?.fileId;
      listening.report(file === undefined ? null : { book, file, ms: offsetMs, speed: s!.speed }, nowMs());
    }
    if (!plays && wasPlaying !== null) {
      listening.report(null, nowMs());
      sendSoon();
    }
    wasPlaying = plays ? book : null;
  });

  // ---- reading

  const pages = new Set<ReadRecorder>();
  function open(bookId: string): PageCount {
    const pageOf = new ReadRecorder(bookId, (p) => {
      if (deps.isOn()) void put([{ book: bookId, way: 'R', from: p.from, to: p.to, at: seconds(p.at), secs: Math.max(1, seconds(p.tookMs)), speed: 0 }]);
    });
    pages.add(pageOf);
    pageOf.rest('hidden', isHidden(), nowMs());
    pageOf.heardUpTo(standsAt(bookId) ?? 0);
    return {
      shown: (from, to, isStep) => pageOf.show(from, to, nowMs(), isStep),
      spoken: (isOn, upTo) => pageOf.rest('voice', isOn, nowMs(), standsAt(bookId) ?? upTo),
      forget: () => pageOf.forget(nowMs()),
      close: () => {
        if (!pages.delete(pageOf)) return;
        pageOf.close(nowMs());
        sendSoon();
      },
    };
  }
  const onVisibility = (): void => {
    for (const p of pages) p.rest('hidden', isHidden(), nowMs());
    if (isHidden()) void leave();
  };
  const onLeave = (): void => void leave();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onLeave);
  }

  // ---- from the native part

  let taking: Promise<void> = Promise.resolve();
  const takeHeard = (): Promise<void> => (taking = taking.then(takeNow).catch(() => {}));
  async function takeNow(): Promise<void> {
    const { elsewhere, local } = deps;
    const waiting = (await local.get<Heard[]>(WAITING)) ?? [];
    const found = await elsewhere?.take().catch(() => null);
    const all = [...waiting, ...(found?.heard ?? [])];
    if (found && found.heard.length > 0) {
      await local.set(WAITING, all);
      await elsewhere!.drop(found.upTo);
    }
    if (all.length === 0) return;
    const rows: Stretch[] = [];
    const still: Heard[] = [];
    for (const h of all) {
      if (!deps.isOn()) continue;
      const book = deps.book(h.book);
      const narration = book && isEbook(book) ? (deps.heard(h.book) ?? (await deps.narrationOf(h.book).catch(() => undefined))) : undefined;
      const told = rowsOf(h, narration);
      if (told) rows.push(...told);
      else if (nowMs() - h.at < WAITS_MS) still.push(h);
    }
    await put(rows);
    if (still.length > 0) await local.set(WAITING, still);
    else await local.del(WAITING);
  }
  const stopBack = deps.elsewhere?.onBack(() => void takeHeard());

  // ---- Drive

  async function sync(): Promise<void> {
    clearTimeout(sending);
    if (deps.elsewhere) await takeHeard();
    await storing;
    if (!deps.hasDrive()) return;
    isUnsent = false;
    await store.sync();
  }

  async function settle(): Promise<void> {
    listening.cut(nowMs());
    if (deps.elsewhere) await takeHeard();
    await storing;
  }

  async function leave(): Promise<void> {
    if (deps.isAway) listening.report(null, nowMs()); // the native part goes on from here
    else listening.cut(nowMs());
    await storing;
    if (isUnsent) await sync();
  }

  function unitOf(bookId: string, { partFileId, partOffsetMs }: FilePlace): number | null {
    const n = deps.heard(bookId);
    const parts = n?.parts.parts ?? deps.entry(bookId)?.parts ?? [];
    const file = parts.findIndex((p) => p.fileId === partFileId);
    if (file < 0) return null;
    return n ? heardUnit(n, file, partOffsetMs) : seconds(parts.slice(0, file).reduce((sum, p) => sum + p.durationMs, 0) + partOffsetMs);
  }

  return {
    store,
    changes: { subscribe: changes.subscribe },
    open,
    settle,
    leave,
    sync,
    sleptThrough(bookId, from, to, isUndone) {
      const [a, z] = [unitOf(bookId, from), unitOf(bookId, to)];
      if (!deps.isOn() || a === null || z === null || (!isUndone && z <= a)) return;
      listening.cut(nowMs());
      void put([{ book: bookId, way: isUndone ? 'U' : 'N', from: a, to: Math.max(a, z), at: seconds(nowMs()), secs: 0, speed: 0 }]);
    },
    finished(bookId) {
      if (!deps.isOn()) return;
      void put([{ book: bookId, way: 'F', from: 0, to: 0, at: seconds(nowMs()), secs: 0, speed: 0 }]);
    },
    async signOut() {
      await leave();
      await store.signedOut();
      await deps.local.del(WAITING).catch(() => {});
    },
    stop() {
      stopWatching();
      stopChanges();
      stopBack?.();
      clearTimeout(sending);
      if (typeof document === 'undefined') return;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onLeave);
    },
  };
}
