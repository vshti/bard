/**
 * The same book in two rooms: this device plays what another linked one plays, in step with it. That one leads, and
 * keeps the place and the statistics. Play, pause and jumps here go to it, and so to both.
 */
import { get, writable, type Readable, type Writable } from 'svelte/store';
import { bookMsAtTime, catchUp, createClock, middleOf, spotAt } from '../core/link/step';
import type { IndexEntry } from '../core/library/index';
import type { Place } from '../core/sync/place';
import type { Book, Library } from '../core/types';
import type { PhoneSpeech, VoiceTeller } from '../platform/types';
import { NoAnswerError, placeOfSpeech, type Playing } from './carryOn';
import type { Links } from './links';

export interface Together {
  /** With whom it is in step. `apartMs`: null until it is known, or while nothing sounds. */
  state: Readable<{ deviceId: string; name: string; eInk: boolean; bookId: string; apartMs: number | null } | null>;
  /** How late the sound comes out here, as with Bluetooth headphones: the player is so much ahead. */
  delayMs: Writable<number>;
  start(playing: Playing): Promise<void>;
  /** The voice here stops, and the other goes on. */
  end(): Promise<void>;
  /** In step no more; the player goes on as it is. */
  leave(): void;
  stop(): void;
}

/** So far apart it jumps; nearer, it plays a little faster or slower. */
const FAR_MS = 700;
/** After a jump or a start the player needs so long until it says where it really is. */
const SETTLES_MS = 2_500;
/** So long what the other says can be from before it was asked. */
const ANSWER_MS = 3_000;
/** A jump of the listener's, and none of the player's own, such as over silence. */
const JUMP_MS = 3_000;
const CLOCK_EVERY_MS = 2_000;
/** Without a word from the other for so long, each goes its own way. */
const GONE_MS = 60_000;
/** The most that a jump can take to sound. */
const MOST_LAG_MS = 1_500;

export function createTogether(deps: {
  links: Pick<Links, 'devices' | 'send' | 'onWord' | 'ask'>;
  teller: Pick<VoiceTeller, 'hear' | 'ask'>;
  library: Readable<Library>;
  entry(bookId: string): IndexEntry | undefined;
  open(book: Book, at: Place): Promise<{ kind: string }>;
  play(bookId: string): Promise<void>;
  /** The player's rate for now; null is the book's own. False when it can't. */
  hurry(rate: number | null): boolean;
  /** While it is a guest, the player keeps no place. */
  beGuest(on: boolean): void;
  delayMs: Writable<number>;
  now?: () => number;
}): Together {
  const { links, teller } = deps;
  const now = deps.now ?? Date.now;
  const state = writable<{ deviceId: string; name: string; eInk: boolean; bookId: string; apartMs: number | null } | null>(null);
  let stops: Array<() => void> = [];
  let run = 0;
  /** It stopped here, and its player has a place that the other may have left long ago. */
  let isLeft = false;

  // ---- one meeting
  let clock = createClock();
  let own: PhoneSpeech | null = null;
  let theirs: PhoneSpeech | null = null;
  let heardAt = 0;
  /** Both play, as far as this device knows. */
  let plays = true;
  /** Until then the player here does what it was told to, and not what the listener did. */
  let tellsOwnUntil = 0;
  /** Until then the other may not have heard yet. */
  let askedUntil = 0;
  let lagMs = 0;
  let jumpedAt: number | null = null;
  let isJoining = false;
  /** It is catching up, or waiting for the other, until then. */
  let catching: ReturnType<typeof setTimeout> | null = null;
  let rate: number | null = null;
  let apart: number[] = [];

  const partsOf = (bookId: string): IndexEntry['parts'] => deps.entry(bookId)?.parts ?? [];

  /** What the other device says now, in this one's time. */
  const byOwnClock = (said: PhoneSpeech): PhoneSpeech => ({ ...said, at: (said.at ?? 0) - (clock.aheadMs() ?? 0) });

  function settle(): void {
    tellsOwnUntil = now() + SETTLES_MS;
    apart = [];
  }

  function setPace(next: number, bookRate: number): void {
    if (catching !== null) clearTimeout(catching);
    catching = null;
    const wanted = Math.round(bookRate * next * 1000) / 1000;
    if (wanted === rate) return;
    if (deps.hurry(wanted)) rate = wanted;
  }

  async function tell(what: Parameters<VoiceTeller['ask']>[0]): Promise<void> {
    settle();
    await teller.ask(what).catch(() => {});
    settle();
  }

  function askOther(what: Parameters<VoiceTeller['ask']>[0]): void {
    const at = get(state);
    if (!at) return;
    askedUntil = now() + ANSWER_MS;
    apart = [];
    void links.ask(at.deviceId, what);
  }

  /** The player here said something. */
  function onOwn(said: PhoneSpeech): void {
    const before = own;
    own = said;
    const at = get(state);
    if (!at || isJoining) return;
    if (said.book !== at.bookId) {
      // Another book was opened here. Before this one was, it is only late.
      if (said.book && before?.book === at.bookId) leave();
      return;
    }
    if (before?.rate !== said.rate) rate = null; // the listener chose another: it isn't what was set here any more
    if (now() >= tellsOwnUntil && before?.book === said.book) {
      if (!!said.plays !== plays) {
        plays = !!said.plays;
        askOther(plays ? { do: 'play', book: at.bookId } : { do: 'pause' });
        settle();
        return;
      }
      const parts = partsOf(at.bookId);
      const was = bookMsAtTime(before, said.at ?? 0, parts);
      const is = bookMsAtTime(said, said.at ?? 0, parts);
      if (was !== null && is !== null && Math.abs(is - was) > JUMP_MS) {
        const spot = spotAt(is - get(deps.delayMs), parts);
        if (spot) askOther({ do: 'seek', book: at.bookId, ...spot });
        jumpedAt = null;
        return;
      }
    }
    look();
  }

  function onTheirs(said: PhoneSpeech): void {
    theirs = said;
    heardAt = now();
    const at = get(state);
    if (!at || isJoining || now() < askedUntil) return;
    if (said.book !== at.bookId) {
      const book = said.plays && said.book ? get(deps.library).books[said.book] : undefined;
      if (book) void join(book).catch(leave);
      return;
    }
    if (!!said.plays === plays) return;
    plays = !!said.plays;
    void tell(plays ? { do: 'play', book: at.bookId } : { do: 'pause' });
  }

  /** How far apart they are, and what to do about it. */
  function look(): void {
    const at = get(state);
    if (!at || !own || !theirs || theirs.book !== at.bookId || !plays || !own.sounds || !theirs.sounds || clock.aheadMs() === null) {
      if (at && at.apartMs !== null && !plays) state.set({ ...at, apartMs: null });
      return;
    }
    if (now() < tellsOwnUntil || now() < askedUntil) return;
    const parts = partsOf(at.bookId);
    const time = own.at ?? now();
    const bookRate = theirs.rate ?? 1;
    const there = bookMsAtTime(byOwnClock(theirs), time, parts);
    const here = bookMsAtTime(own, time, parts);
    if (there === null || here === null) return;
    const aim = there + get(deps.delayMs) * bookRate;
    apart = [...apart, (aim - here) / bookRate].slice(-3);
    const isFar = apart.slice(-2).every((ms) => Math.abs(ms) > FAR_MS);
    // What was measured on the way tells nothing of where it gets to.
    if (catching !== null && !isFar) return;
    if (apart.length < (isFar ? 2 : 3)) return;
    const by = middleOf(apart);
    state.set({ ...at, apartMs: Math.round(by) });
    // What is missing after a jump is how long it took to sound.
    if (jumpedAt !== null) lagMs = Math.min(MOST_LAG_MS, Math.max(0, lagMs + by));
    jumpedAt = null;
    if (Math.abs(by) > FAR_MS) {
      const spot = spotAt(aim + (now() - time + lagMs) * bookRate, parts);
      if (!spot) return;
      jumpedAt = now();
      setPace(1, bookRate);
      void tell({ do: 'seek', book: at.bookId, ...spot });
      return;
    }
    const next = catchUp(by);
    setPace(next?.pace ?? 1, bookRate);
    if (!next) return;
    catching = setTimeout(() => {
      setPace(1, bookRate);
      apart = [];
    }, next.forMs);
  }

  async function join(book: Book): Promise<void> {
    const at = get(state)!;
    const mine = run;
    isJoining = true;
    try {
      const said = theirs && byOwnClock(theirs);
      const place = said && placeOfSpeech({ ...said, ms: (said.ms ?? 0) + (said.sounds ? Math.max(0, now() - said.at!) * (said.rate ?? 1) : 0) }, deps.entry(book.id));
      if (!place) throw new NoAnswerError(at.name);
      const opened = await deps.open(book, place);
      if (mine !== run) return;
      if (opened.kind === 'superseded') return leave();
      deps.beGuest(true); // not before: the book that was open here has its place to keep
      state.set({ ...at, bookId: book.id, apartMs: null });
      await deps.play(book.id);
      plays = true;
      rate = null; // a book that opens has its own
      setPace(1, theirs?.rate ?? 1);
      settle();
    } finally {
      isJoining = false;
    }
  }

  function clear(): void {
    run++;
    stops.forEach((s) => s());
    stops = [];
    if (rate !== null) deps.hurry(null);
    rate = null;
    if (catching !== null) clearTimeout(catching);
    catching = null;
    own = theirs = jumpedAt = null;
    apart = [];
    state.set(null);
  }
  function leave(): void {
    if (!get(state)) return;
    clear();
    deps.beGuest(false);
  }

  return {
    state,
    delayMs: deps.delayMs,
    async start({ device, book }) {
      clear();
      isLeft = false;
      clock = createClock();
      theirs = device.said;
      heardAt = now();
      askedUntil = tellsOwnUntil = 0;
      isJoining = true; // from here on, until both play
      state.set({ deviceId: device.id, name: device.name, eInk: device.eInk, bookId: book.id, apartMs: null });
      const mine = run;
      let n = 0;
      const asked = new Map<number, number>();
      const askTime = (): void => {
        if (now() - heardAt > GONE_MS) return leave();
        asked.clear(); // what comes later than this tells nothing
        asked.set(++n, now());
        links.send(device.id, { t: 'time', n });
      };
      let first!: () => void;
      const hasTime = new Promise<void>((resolve) => (first = resolve));
      stops = [
        links.onWord((id, word) => {
          if (id !== device.id) return;
          if (word.t === 'timeIs' && typeof word.at === 'number') {
            const askedAt = asked.get(word.n);
            if (askedAt === undefined) return;
            clock.heard(askedAt, now(), word.at);
            first();
          } else if ((word.t === 'said' || word.t === 'done') && word.said?.v === 1) onTheirs(word.said);
          else if (word.t === 'here') heardAt = now();
        }),
        teller.hear(onOwn),
      ];
      askTime();
      const timer = setInterval(askTime, CLOCK_EVERY_MS);
      stops.push(() => clearInterval(timer));
      try {
        const isThere = await Promise.race([hasTime.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), ANSWER_MS))]);
        if (mine !== run) return;
        if (!isThere) throw new NoAnswerError(device.name);
        await join(book);
      } catch (err) {
        if (mine === run) leave();
        throw err;
      }
    },
    async end() {
      if (!get(state)) return;
      clear();
      isLeft = true;
      await teller.ask({ do: 'pause' }).catch(() => {});
      const stop = teller.hear((said) => {
        // It plays by itself again: from there on it counts.
        if (!said.plays) return;
        queueMicrotask(() => stop());
        if (isLeft) deps.beGuest(false);
        isLeft = false;
      });
    },
    leave,
    stop: clear,
  };
}
