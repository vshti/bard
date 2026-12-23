/**
 * Plan 3.1: who keeps the place. While Android shows Bard, the screens do: the
 * controller saves and the sync engine sends. Otherwise the native part does.
 * This runs the change between the two. Never both, and in doubt neither sends.
 *
 * Android can stop the web code at any moment, so nothing here trusts what was
 * true before a wait: `owns` asks the native part, which takes over by itself
 * 15 s after Bard left the screen.
 */
import { get } from 'svelte/store';
import { recheckOpenBook } from '../../app/lifecycle';
import type { PositionMove, Session } from '../../core/player/controller';
import { filePlaceOf } from '../../core/sync/place';
import { indexEntries, library, openResult, positionMove, settings, type AppContext } from '../../ui/stores/app';
import type { Handover } from '../types';
import type { BardNative, Handoff, NativeReturn } from './bridge';

/** The native part takes over by itself this long after Bard left the screen. */
export const TAKEOVER_MS = 15_000;
/** How long after leaving an upload may still end. */
export const SETTLE_MS = 12_000;
/** A Play or an answer under way when Bard leaves gets this much of that. */
const FINISH_MS = 5_000;
/** The last hand-off must be there by then, or the native part goes on from the one before. */
const HAND_OVER_MS = 14_000;
/** How long a native call may take; `takeBack` waits up to 5 s for an upload there. */
const CALL_MS = 10_000;
/** How long the first screen waits for the place. */
const START_MS = 6_000;
const OWNER_MS = 2_000;
const RETRY_MS = 2_000;
/** After the return, a look in Drive goes before the flush for at most this long. */
const LOOK_FIRST_MS = 5_000;

/** Where an Undo for a book is kept: Android may close Bard before anybody saw the bar. */
const moveKey = (bookId: string): string => `moved/${bookId}`;

/**
 * - `taking`: the place is native, and Bard asks for it.
 * - `stored`: it is taken and stored; the native part has yet to hear that. Nothing is sent.
 * - `here`: it is ours.
 * - `leaving`: Bard is off screen, and has up to 15 s.
 * - `away`: it is native.
 */
type Phase = 'taking' | 'stored' | 'here' | 'leaving' | 'away';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Rejects when `p` takes longer. */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no answer in time')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export function createHandover({ ctx, native }: { ctx: AppContext; native: BardNative }): Handover {
  const { controller, sync, local } = ctx;
  let phase: Phase = 'taking';
  let shown = true;
  let leftAtMs = 0;
  /** Counts how often Bard left the screen: what was given back before that is no longer all there is. */
  let visits = 0;
  let disposed = false;
  /** The controller has the place, so books may be opened. */
  let usable = false;
  let failures = 0;
  /** The last `takeBack`, for `returned`. */
  let given = 0;
  let waiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];

  /** Resolves when Bard comes, goes, or the place changes hands. */
  let changed: Promise<void>;
  let change!: () => void;
  const renew = (): void => void (changed = new Promise((resolve) => (change = resolve)));
  renew();
  const orChange = (p: Promise<unknown>): Promise<unknown> => Promise.race([p, changed]);
  /** A native answer; rejects when it is late, or when Bard has come or gone meanwhile. */
  const answer = <T>(p: Promise<T>): Promise<T> => {
    const moved = changed.then((): T => {
      throw new Error('no longer wanted');
    });
    return Promise.race([within(p, CALL_MS), moved]);
  };
  const notify = (): void => {
    const tell = change;
    renew();
    tell();
  };

  /** Never with details: they could name a book. */
  const report = (what: string): void => console.warn(`bard handover: ${what} failed, trying again`);

  // ------------------------------------------------------------ who owns it

  const active = (): boolean => phase === 'here' || phase === 'leaving';

  /** Bard let go too late, or never heard that it left the screen. */
  function overtaken(): void {
    phase = 'away';
    usable = false;
    void controller.detach();
    notify();
    kick();
  }

  async function mayWrite(): Promise<boolean> {
    if (!active()) return false;
    const ours = await native.mayWrite();
    if (!ours && active()) overtaken();
    return ours && active();
  }

  async function owns(): Promise<boolean> {
    if (phase === 'stored') return shown;
    try {
      return await within(mayWrite(), OWNER_MS);
    } catch {
      // No answer is not a no. What is saved carries the time it was heard, so
      // it can't replace anything heard natively since; and nothing is sent.
      return active();
    }
  }

  // --------------------------------------------------------------- hand-off

  /** Each refresh counts one up; hand-offs go one at a time, so an older one never arrives last. */
  let wanted = 0;
  let delivered = 0;
  let delivering: Promise<void> | null = null;
  /** The last hand-off that arrived, to leave out one that is the same. */
  let last = '';

  function refresh(): void {
    wanted++;
    if (active()) delivering ??= deliver();
  }

  async function deliver(): Promise<void> {
    while (delivered !== wanted && active() && !disposed) {
      const turn = wanted;
      const visit = visits;
      try {
        const handoff = await makeHandoff();
        const text = JSON.stringify(handoff);
        if (handoff && text !== last && (await owns())) {
          await within(native.putHandoff(handoff), CALL_MS);
          if (visit === visits) last = text;
        }
        delivered = turn;
      } catch {
        report('a hand-off');
        await pause(RETRY_MS);
      }
    }
    delivering = null;
  }

  async function makeHandoff(): Promise<Handoff | null> {
    const session = controller.session;
    if (!session) return null;
    const { record, base, unsent, question } = await sync.handOver(session.bookId);
    if (controller.session?.bookId !== session.bookId) return makeHandoff();
    const { bookId: id, title, author, book, speed, sleep, undecided } = session;
    const { skipBackMs, skipForwardMs, skipSilence, volumeBoost, followLastPosition } = get(settings);
    const totalMs = book.parts.reduce((sum, p) => sum + p.durationMs, 0);
    return {
      v: 1,
      device: { id: ctx.device.id, name: ctx.device.name },
      book: {
        id,
        title,
        author,
        read: book.read,
        parts: book.parts.map(({ fileId, durationMs }) => ({ fileId, durationMs })),
        chapters: session.chapters.map(({ title, startMs }, i, all) => ({
          title,
          startMs,
          endMs: all[i + 1]?.startMs ?? totalMs,
        })),
      },
      record,
      base,
      unsent,
      question: question || undecided,
      speed,
      sleep,
      settings: {
        skipBackMs,
        skipForwardMs,
        skipSilence,
        volumeBoost,
        followLastPosition,
        // Task 11 makes these two settings; this is the place to connect them.
        resumeAfterCall: true,
        pauseOnUnplug: true,
      },
    };
  }

  // ----------------------------------------------------------------- moves

  /** One write or read of a kept move at a time. */
  let moveChain: Promise<unknown> = Promise.resolve();
  const inMoves = (fn: () => Promise<void>): Promise<void> => {
    const run = moveChain.then(fn);
    moveChain = run.catch(() => report('keeping an Undo'));
    return run;
  };

  function moveOf({ bookId, moved }: NativeReturn): PositionMove | null {
    if (!moved) return null;
    const { from, toMs, deviceName } = moved;
    const previous = from && {
      ...filePlaceOf(from),
      deviceId: sync.deviceId,
      deviceName: ctx.device.name,
      listenedAt: from.listenedAt,
    };
    return { bookId, toMs, deviceName, previous };
  }

  let bar: PositionMove | null = null;
  function onMove(move: PositionMove | null): void {
    const before = bar;
    bar = move;
    if (move?.previous) {
      void inMoves(() => local.set(moveKey(move.bookId), move)).catch(() => {});
    } else if (!move && before?.previous && controller.currentBookId === before.bookId) {
      // Undone, closed or seen for long enough; not when another book took its place, or by a late timer.
      void inMoves(async () => {
        if (await owns()) await local.del(moveKey(before.bookId));
      }).catch(() => {});
    }
  }

  /** The bar of the open book, if one was never answered. */
  function showKeptMove(): void {
    void inMoves(async () => {
      const bookId = controller.currentBookId;
      if (bookId === null || get(positionMove)) return;
      const move = await local.get<PositionMove>(moveKey(bookId));
      if (move && usable && !get(positionMove)) controller.showMove(move);
    }).catch(() => {});
  }

  // ----------------------------------------------------- back on the screen

  async function takeHold(): Promise<void> {
    const visit = visits;
    const stale = (): boolean => visit !== visits || !shown || disposed;
    try {
      if (phase !== 'stored') {
        phase = 'taking';
        const back = await answer(native.takeBack());
        controller.listen();
        if (stale()) return;
        given = back.id;
        const { place } = back;
        const move = place && moveOf(place);
        // First: it may be the only copy of the place that was left.
        if (move?.previous) await inMoves(() => local.set(moveKey(move.bookId), move));
        if (place) await sync.takeBack(place);
        if (stale()) return;
        phase = 'stored';
        await attach(place);
        if (stale()) return await dropHold();
        if (move) controller.showMove(move);
        usable = true;
        const ready = waiters;
        waiters = [];
        for (const w of ready) w.resolve();
        showKeptMove();
      }
      await answer(native.returned(given));
      if (stale()) return await dropHold();
      failures = 0;
      phase = 'here';
      last = ''; // the native part goes on from its own places until it has a new one
      refresh();
      notify();
      void afterReturn();
    } catch {
      if (stale()) return dropHold();
      failures++;
      if (!usable) {
        await dropHold();
        if (failures > 1) {
          const waiting = waiters;
          waiters = [];
          for (const w of waiting) w.reject(new Error('The place is not back from the player yet.'));
        }
      }
      report('taking the place back');
      notify();
      await orChange(pause(RETRY_MS));
    }
  }

  /** The place is native after all: nothing was confirmed, or Bard has left again. */
  async function dropHold(): Promise<void> {
    if (phase === 'stored' || phase === 'here') phase = 'taking';
    usable = false;
    if (phase === 'taking') await controller.detach(!shown); // a tap still counts at the next try
  }

  /** Gives the controller the book that plays, or else the one that is open on screen. */
  async function attach(place: NativeReturn | null): Promise<void> {
    const open = controller.currentBookId;
    const live = place?.live ?? null;
    // The open book, though the last hand-off that arrived was of the one before: then only the player knows its place.
    const later = live !== null && open !== null && open !== place!.bookId && controller.plays(live.fileIds);
    const bookId = live && !later && (live.playing || open === null) ? place!.bookId : open;
    if (bookId === null) return controller.resume();
    const found = bookId === open ? controller.opened : await fromLibrary(bookId);
    if (found) return controller.attach(found.book, found.entry, later || bookId === place?.bookId ? live : null);
    if (live?.playing) {
      // Nobody would keep the place of this sound any more. The next try gets where it stopped.
      await within(native.pause(), CALL_MS);
      throw new Error('not in the library');
    }
    controller.resume();
  }

  async function fromLibrary(bookId: string): Promise<ReturnType<typeof opened>> {
    const raw = ctx.books.rawBook(bookId);
    const entry = raw && (await within(ctx.index.ensure(raw), CALL_MS).catch(() => null));
    if (!entry) return null;
    ctx.books.opened(entry);
    return opened(bookId);
  }

  function opened(bookId: string): typeof controller.opened {
    const book = get(library).books[bookId];
    const entry = get(indexEntries)[bookId];
    return book && entry ? { book, entry } : null;
  }

  /** What coming back to the screen does on the web too. */
  async function afterReturn(): Promise<void> {
    void ctx.syncEdits();
    // With a question up, it may lack the place that has just come back.
    const look = get(openResult) ? controller.recheck() : recheckOpenBook(ctx);
    // The look first: it settles what a flush would have to record as a conflict.
    await Promise.race([look.catch(() => {}), pause(LOOK_FIRST_MS)]);
    // The engine can't see the gate open, so what waited goes now.
    await ctx.requestFlush();
  }

  // --------------------------------------------------------- off the screen

  async function letGo(): Promise<void> {
    if (phase === 'here') {
      phase = 'leaving';
      const visit = visits;
      const left = (ms: number): number => Math.max(0, leftAtMs + ms - Date.now());
      // Heard too late, as the web code was stopped. At once: what the player said since is waiting too.
      if (left(TAKEOVER_MS) === 0) return overtaken();
      void controller.saveIfChanged().catch(() => {});
      await orChange(controller.finishing(Math.min(FINISH_MS, left(SETTLE_MS))));
      usable = false;
      await controller.detach();
      const gone = (): boolean => !shown && visit === visits && phase === 'leaving' && !disposed;
      if (gone()) {
        void ctx.requestFlush();
        await orChange(sync.settled(left(SETTLE_MS)));
      }
      if (gone()) {
        refresh();
        const turn = wanted;
        while (gone() && delivered < turn && left(HAND_OVER_MS) > 0) {
          await orChange(Promise.race([delivering ?? Promise.resolve(), pause(left(HAND_OVER_MS))]));
        }
        // Without it the native part waits out its 15 s, and goes on from the hand-off before.
        if (gone() && delivered >= turn && (await owns()) && gone()) {
          phase = 'away';
          native.leave().catch(() => {}); // then it takes over by itself
        }
      }
    } else {
      // Bard left while it was taking the place back: the native part still has everything.
      await dropHold();
      if (!shown) native.leave().catch(() => {});
    }
    phase = 'away';
    notify();
  }

  // ------------------------------------------------------------------ wiring

  /** One step at a time, until what is on the screen and who has the place agree. */
  let running = false;
  function kick(): void {
    if (running || disposed) return;
    running = true;
    void (async () => {
      while (!disposed) {
        if (shown && phase !== 'here') await takeHold();
        else if (!shown && phase !== 'away') await letGo();
        else break;
      }
      running = false;
    })();
  }

  let started = false;
  const stopListening = native.onScreen((e) => {
    if (e.shown && shown) return;
    if (!e.shown) {
      leftAtMs = e.atMs;
      visits++;
    }
    shown = e.shown;
    notify();
    if (started) kick();
  });

  let before: Session | null = null;
  function onState(): void {
    const session = controller.session;
    const keys = Object.keys(session ?? {}) as Array<keyof Session>;
    const same = (key: keyof Session): boolean =>
      key === 'sleep' ? JSON.stringify(session?.sleep) === JSON.stringify(before?.sleep) : session?.[key] === before?.[key];
    if (!!session === !!before && keys.every(same)) return;
    const opened = session?.bookId !== before?.bookId || session?.undecided !== before?.undecided;
    before = session;
    refresh();
    if (opened && session && !session.undecided) showKeptMove();
  }

  sync.setUploadGate(mayWrite);
  void controller.detach(); // until the place is back
  const stops = [
    stopListening,
    controller.state.subscribe(onState),
    controller.decision.subscribe(refresh),
    controller.moved.subscribe(onMove),
    settings.subscribe(refresh),
    sync.onDriveSeen(refresh),
    sync.onChange((c) => {
      if (c.kind === 'forget') void inMoves(() => local.del(moveKey(c.bookId))).catch(() => {});
      refresh();
    }),
  ];

  return {
    async start() {
      started = true;
      const first = changed;
      kick();
      await Promise.race([first, pause(START_MS)]);
    },
    ready: () => (usable ? Promise.resolve() : new Promise((resolve, reject) => waiters.push({ resolve, reject }))),
    owns,
    dispose() {
      disposed = true;
      for (const stop of stops) stop();
      notify();
    },
  };
}
