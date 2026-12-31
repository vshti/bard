/**
 * Plan 5: a book of the library is matched to one on hardcover.app; its status goes there when the reader says so, and
 * its progress by itself while it is being read there. What fails for want of a connection is sent later.
 */
import { derived, get, writable, type Readable } from 'svelte/store';
import type { ProgressRecord } from '../core/sync/records';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { KeyValueStore } from '../platform/types';
import { editionsOf, searchBooks } from '../core/hardcover/catalog';
import { createAsk, HardcoverError, mayWorkLater, type Ask, type HardcoverProblem } from '../core/hardcover/client';
import type { FoundCover } from '../core/covers/openLibrary';
import { detailsOf, type Details } from '../core/hardcover/details';
import { LinkStore } from '../core/hardcover/linkStore';
import { findEntry, putProgress, putShelf, shelfOf, whoAmI, type Account, type Sent } from '../core/hardcover/readerShelf';
import { changedAt, fieldOf, type Fields, type Link } from '../core/hardcover/records';
import { createSignIn, SignInError, type SignInCode } from '../core/hardcover/signIn';
import { READ, READING, WANT, type Edition, type FoundBook, type Match, type Shelf, type Status } from '../core/hardcover/types';

export { HardcoverError, SignInError };
export { likelyEdition } from '../core/hardcover/catalog';
export { PAUSED, READ, READING, STOPPED, WANT } from '../core/hardcover/types';
export type { Account, Details, Edition, FoundBook, HardcoverProblem, Link, Match, Shelf, SignInCode, Status };

const ACCOUNT_KEY = 'bard-hardcover-account';
/** Whose shelf the records speak of. */
const LAST_USER_KEY = 'bard-hardcover-last-user';
const LOCK = 'bard-hardcover-send';
/** Progress goes when the place has rested for so long, and while it doesn't, so often. */
const REST_MS = 60_000;
const EVERY_MS = 15 * 60_000;
/** Whoever only looks into a book isn't reading it. */
const READING_AFTER_MS = 60_000;
/** Less than this is no news. */
const STEP = 0.001;
const MOST_COVERS = 30;
const DETAILS_AGE_MS = 30 * 86_400_000;
/** Hardcover takes 60 requests a minute. */
const AT_ONCE = 10;

/** How far a book is. `seconds`: of an audiobook. */
export interface Reached {
  fraction: number;
  seconds?: number;
}

export interface BookState {
  /** Null: not matched. */
  match: Match | null;
  /** In Bard. */
  shelf: Shelf | null;
  /** On Hardcover, when it was last asked. */
  there: Status | null;
  /** Something still has to be sent. */
  waits: boolean;
  sending: boolean;
  /** 0 to 1. */
  sent: number | null;
  details: Details | null;
}

/** `code`: what the reader says yes to at Hardcover; null until Hardcover has given one. `problem`: why the last try came to nothing. */
export type Connecting = { isOn: true; code: SignInCode | null } | { isOn: false; problem?: unknown };

export interface Hardcover {
  /** Null: not connected. */
  account: Readable<Account | null>;
  /** Hardcover ended the sign-in. */
  signedOut: Readable<boolean>;
  links: Readable<Record<string, Link>>;
  /** Whether Hardcover should hear of it too: a matched book that was begun or finished here. */
  question: Readable<{ bookId: string; status: Status } | null>;
  /** Why the last thing about a book could not be sent by itself. */
  problems: Readable<Record<string, HardcoverProblem>>;
  stateOf(link: Link | undefined, record: ProgressRecord | undefined): BookState;
  connecting: Readable<Connecting>;
  /**
   * Resolves when it is over, well or not: see `connecting`. It goes on without the screen that began it, and in the
   * next page when this one goes.
   */
  connect(): Promise<void>;
  cancelConnect(): Promise<void>;
  disconnect(): Promise<void>;
  /** For what only reads. Rejects when nobody is connected. */
  ask: Ask;
  search(words: string, signal?: AbortSignal): Promise<FoundBook[]>;
  editions(hardcoverId: number, signal?: AbortSignal): Promise<Edition[]>;
  /** Resolves once the match is stored. What Hardcover has of the book comes after it, if it can be asked. */
  choose(bookId: string, match: Match): Promise<void>;
  removeMatch(bookId: string): Promise<void>;
  /** Asks what Hardcover has of the book now: its status and days. Null: nothing. Rejects without an answer. */
  look(bookId: string): Promise<Shelf | null>;
  /** Asks what Hardcover says of the book, and keeps it. Unless `anew`, only when that is not known or old. Rejects without an answer. */
  learn(bookId: string, anew?: boolean): Promise<void>;
  /** The covers of the matched book's versions, those of the wanted kind first. None without a match or a sign-in. */
  covers(bookId: string, kind: 'audio' | 'ebook', signal?: AbortSignal): Promise<FoundCover[]>;
  /** `alsoThere`: `later` when it could not be sent now. Rejects when Hardcover refuses it; Bard has the status then. */
  setStatus(bookId: string, shelf: Shelf, alsoThere: boolean): Promise<'here' | 'sent' | 'later'>;
  /** Not now: Hardcover stays as it is, and the question doesn't come again. */
  dismiss(): Promise<void>;
  /** Also when Hardcover is further on. Rejects when it can't be sent. */
  sendNow(bookId: string): Promise<Sent['result'] | 'nothing'>;
  setSending(bookId: string, on: boolean): Promise<void>;
  /** A place was stored, here or by another device. */
  moved(record: ProgressRecord): void;
  load(): Promise<void>;
  /** Exchanges with Drive, then sends what waits. Never rejects. */
  sync(): Promise<void>;
  /** Bard leaves the screen: sends what waits for a rest. */
  leave(): void;
  stop(): void;
}

export interface HardcoverDeps {
  clientId: string;
  fetchFn: typeof fetch;
  local: KeyValueStore;
  remote: AppDataStore;
  now: () => Date;
  deviceId: string;
  /** Signed in to Drive. */
  hasDrive: () => boolean;
  records: Readable<Record<string, ProgressRecord>>;
  /** Null: not known, or nothing was read. */
  reached: (record: ProgressRecord) => Reached | null;
  library: Readable<{ books: Record<string, unknown> }>;
  markFinished: (bookId: string, finished: boolean) => Promise<void>;
}

export function createHardcover(deps: HardcoverDeps): Hardcover {
  const { local, now } = deps;
  const recordOf = (bookId: string): ProgressRecord | undefined => get(deps.records)[bookId];
  const time = (): number => now().getTime();
  const signIn = createSignIn({ clientId: deps.clientId, local, fetchFn: deps.fetchFn, now: time });
  const ask = createAsk({ fetchFn: deps.fetchFn, access: signIn, now: time });
  const store = new LinkStore({ remote: deps.remote, local, now });

  const account = writable<Account | null>(null);
  const signedOut = writable(false);
  const connecting = writable<Connecting>({ isOn: false });
  const links = writable<Record<string, Link>>({});
  const problems = writable<Record<string, HardcoverProblem>>({});
  /** Books that were begun or finished here since Bard started. */
  const news = writable<Record<string, Status>>({});
  store.onChange(() => links.set(store.all()));

  const stateOf: Hardcover['stateOf'] = (link, record) => {
    const match = fieldOf(link, 'match') ?? null;
    const details = fieldOf(link, 'details');
    const said = fieldOf(link, 'shelf') ?? null;
    let shelf = said;
    // What was read or finished after the status was chosen.
    if (record && record.updatedAt > (changedAt(link, 'shelf') ?? '')) {
      if (record.finished) shelf = said?.status === READ ? said : { status: READ };
      else if (record.bookPositionMs > 0 && (!said || said.status === READ || said.status === WANT)) shelf = { status: READING };
    }
    return {
      match,
      shelf,
      there: fieldOf(link, 'there')?.status ?? null,
      waits: !!match && !!fieldOf(link, 'todo'),
      sending: fieldOf(link, 'sending') ?? true,
      sent: fieldOf(link, 'sent')?.fraction ?? null,
      details: details && details.bookId === match?.id && details.editionId === (match.edition?.id ?? null) ? details : null,
    };
  };

  /** What to ask about a book, if anything. `status`: what happened here. */
  const openQuestion = (link: Link | undefined, status: Status): boolean => {
    if (!fieldOf(link, 'match') || fieldOf(link, 'todo')) return false;
    return fieldOf(link, 'there')?.status !== status && fieldOf(link, 'asked') !== status;
  };
  const question = derived([links, account, news, deps.records, deps.library], ([$links, $account, $news, $records, $library]) => {
    if (!$account) return null;
    for (const [bookId, status] of Object.entries($news)) {
      if (openQuestion($links[bookId], status) && $library.books[bookId]) return { bookId, status };
    }
    // Finished, and Bard was closed before the answer.
    for (const [bookId, link] of Object.entries($links)) {
      const record = $records[bookId];
      if (!record?.finished || !$library.books[bookId] || record.updatedAt < (changedAt(link, 'asked') ?? '')) continue;
      if (fieldOf(link, 'there')?.status === READING && openQuestion(link, READ)) return { bookId, status: READ };
    }
    return null;
  });

  const lost = async (): Promise<void> => {
    account.set(null);
    signedOut.set(true);
    await local.del(ACCOUNT_KEY).catch(() => {});
  };
  /** One request after the other, in all tabs, so that two for one book never cross. */
  const alone = <T>(fn: () => Promise<T>): Promise<T> =>
    globalThis.navigator?.locks ? (navigator.locks.request(LOCK, fn) as Promise<T>) : fn();
  let line: Promise<unknown> = Promise.resolve();
  const inLine = <T>(bookId: string, fn: (user: Account) => Promise<T>): Promise<T> => {
    const run = line.then(() => alone(async () => {
      const user = get(account);
      if (!user) throw new HardcoverError('signin');
      // Another tab may have connected somebody else, and the sign-in is shared.
      const stored = (await local.get<Account>(ACCOUNT_KEY)) ?? null;
      if (stored?.id !== user.id) {
        account.set(stored);
        throw new HardcoverError('signin');
      }
      try {
        await store.refresh(bookId);
        return await fn(user);
      } catch (e) {
        if (e instanceof HardcoverError && e.why === 'signin') await lost();
        throw e;
      }
    }));
    line = run.catch(() => {});
    return run;
  };

  const problem = (bookId: string, e: unknown): void => {
    problems.update(({ [bookId]: _, ...rest }) => (e === null ? rest : { ...rest, [bookId]: e instanceof HardcoverError ? e.why : 'offline' }));
  };

  /** Only reads, so it needn't wait for its turn. */
  const reading = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (!get(account)) throw new HardcoverError('signin');
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HardcoverError && e.why === 'signin') await lost();
      throw e;
    }
  };

  const isMatch = (link: Link | undefined, id: number): boolean => fieldOf(link, 'match')?.id === id;

  /** Sends the status that waits. */
  const pushStatus = (bookId: string): Promise<void> =>
    inLine(bookId, async (user) => {
      const link = store.get(bookId);
      const [match, todo] = [fieldOf(link, 'match'), fieldOf(link, 'todo')];
      if (!match || !todo) return;
      const at = changedAt(link, 'todo');
      const done = (more: Partial<Fields>): Promise<void> =>
        // Not when something else was chosen meanwhile.
        store.change(bookId, (l) => ({ ...(isMatch(l, match.id) ? more : {}), ...(changedAt(l, 'todo') === at ? { todo: null } : {}) }));
      if (todo.user !== user.id) return done({}); // it was for another shelf
      try {
        const entry = await putShelf(ask, user.id, match, todo);
        const before = fieldOf(link, 'there')?.status;
        if (before !== entry.status) vain.delete(bookId);
        await done({ there: { status: entry.status }, ...(before === entry.status ? {} : { sent: null }) });
        problem(bookId, null);
      } catch (e) {
        problem(bookId, e);
        if (!mayWorkLater(e)) await done({});
        throw e;
      }
    });

  /** So far it was sent in vain: Hardcover is further on, or doesn't know the length. */
  const vain = new Map<string, number>();
  /** How far the book is, if Hardcover should hear it without being asked. */
  const dueProgress = (bookId: string): Reached | null => {
    const link = store.get(bookId);
    const record = recordOf(bookId);
    const { match, there, sending, sent } = stateOf(link, record);
    if (!get(account) || !match || !sending || there !== READING || fieldOf(link, 'todo') || !record || record.finished) return null;
    const reached = deps.reached(record);
    return reached && reached.fraction - Math.max(sent ?? 0, vain.get(bookId) ?? 0) >= STEP ? reached : null;
  };
  const pushProgress = (bookId: string, byHand: boolean): Promise<Sent['result'] | null> =>
    inLine(bookId, async (user) => {
      const record = recordOf(bookId);
      const match = fieldOf(store.get(bookId), 'match');
      const reached = byHand ? record && deps.reached(record) : dueProgress(bookId);
      if (!match || !reached) return null;
      try {
        const { result, entry } = await putProgress(ask, user.id, match, reached, byHand);
        if (result === 'sent') vain.delete(bookId);
        else vain.set(bookId, reached.fraction);
        await store.change(bookId, (l) => (isMatch(l, match.id) ? { there: { status: entry?.status ?? null }, ...(result === 'sent' ? { sent: { fraction: reached.fraction } } : {}) } : null));
        problem(bookId, null);
        return result;
      } catch (e) {
        problem(bookId, e);
        throw e;
      }
    });

  // ---- when progress goes -----------------------------------------------------
  const resting = new Map<string, { since: number; timer: ReturnType<typeof setTimeout> }>();
  const sendRested = (bookId: string): void => {
    clearTimeout(resting.get(bookId)?.timer);
    resting.delete(bookId);
    if (dueProgress(bookId)) void pushProgress(bookId, false).then(saveSoon, () => {});
  };
  const rest = (bookId: string): void => {
    const since = resting.get(bookId)?.since ?? time();
    clearTimeout(resting.get(bookId)?.timer);
    const left = Math.max(0, Math.min(REST_MS, since + EVERY_MS - time()));
    resting.set(bookId, { since, timer: setTimeout(() => sendRested(bookId), left) });
  };

  /** Where each book was when it first moved here. */
  const begun = new Map<string, { at: number; ms: number }>();
  const lastFinished = new Map<string, boolean>();

  /** What changed here goes to Drive as well. */
  const saveSoon = (): void => {
    if (deps.hasDrive()) void store.sync();
  };

  let sending: Promise<void> | null = null;
  /** `statuses`: also those, once it is known that no other device sent a later one. */
  const sendAll = (statuses: boolean): Promise<void> =>
    (sending ??= (async () => {
      if (!get(account)) return;
      const all = Object.keys(store.all());
      const jobs = [
        ...all.filter((id) => statuses && stateOf(store.get(id), undefined).waits).map((id) => () => pushStatus(id)),
        ...all.filter((id) => dueProgress(id)).map((id) => () => pushProgress(id, false)),
      ].slice(0, AT_ONCE);
      for (const job of jobs) {
        try {
          await job();
        } catch (e) {
          const only = e instanceof HardcoverError && (e.why === 'refused' || (e.why === 'offline' && e.answered));
          if (!only) break; // the others would fail in the same way
        }
      }
      if (jobs.length > 0) saveSoon();
    })().finally(() => (sending = null)));

  const canAsk = (bookId: string): boolean => !!get(account) && !!fieldOf(store.get(bookId), 'match');
  /** Books whose status there was asked since Bard started. */
  const seen = new Set<string>();

  let loaded: Promise<void> | null = null;
  const load = (): Promise<void> =>
    (loaded ??= (async () => {
      if (await signIn.isSignedIn()) account.set((await local.get<Account>(ACCOUNT_KEY)) ?? null);
      await store.load();
      if (!get(account)) void enter((onCode, signal) => signIn.resume(onCode, signal));
    })().catch((e: unknown) => {
      loaded = null;
      throw e;
    }));

  const look: Hardcover['look'] = (bookId) =>
    inLine(bookId, async (user) => {
      const match = fieldOf(store.get(bookId), 'match');
      if (!match) return null;
      const entry = await findEntry(ask, user.id, match.id);
      const status = entry?.status ?? null;
      await store.change(bookId, (l) => {
        const before = fieldOf(l, 'there');
        if (!isMatch(l, match.id) || (before && before.status === status)) return null;
        // Another status can mean another reading, which begins at nothing.
        vain.delete(bookId);
        return { there: { status }, sent: null };
      });
      return entry && shelfOf(entry);
    });

  /** Something happened here. Hardcover may know it already, so it is asked first. */
  const telling = new Set<string>();
  const tell = async (bookId: string, status: Status): Promise<void> => {
    const link = store.get(bookId);
    if (telling.has(bookId) || (fieldOf(link, 'match') && !openQuestion(link, status))) return;
    if (canAsk(bookId)) {
      telling.add(bookId);
      await look(bookId).catch(() => {});
      telling.delete(bookId);
    }
    if ((recordOf(bookId)?.finished ?? false) === (status === READ)) news.update((n) => ({ ...n, [bookId]: status }));
  };
  /** The reader said what they want. Only what happens from now on is asked about. */
  const answered = (bookId: string): void => {
    begun.delete(bookId);
    news.update(({ [bookId]: _, ...rest }) => rest);
  };

  const sync = async (): Promise<void> => {
    await load().catch(() => {});
    await sendAll(deps.hasDrive() && (await store.sync()));
  };

  /** Who it is, once Hardcover has let Bard in. */
  const arrive = async (signal: AbortSignal): Promise<void> => {
    const user = await whoAmI(ask).catch(async (e: unknown) => {
      // Without an answer the next start asks again.
      if (!(e instanceof HardcoverError) || e.why !== 'offline') await signIn.signOut();
      throw e;
    });
    signal.throwIfAborted();
    const before = await local.get<number>(LAST_USER_KEY);
    if (before !== undefined && before !== user.id) {
      for (const id of Object.keys(store.all())) await store.change(id, { there: { status: null }, todo: null, sent: null, asked: null });
    }
    await local.set(LAST_USER_KEY, user.id);
    await local.set(ACCOUNT_KEY, user);
    await signIn.settled();
    account.set(user);
    signedOut.set(false);
    problems.set({});
    vain.clear();
    void sync();
  };

  let entering: { stop: AbortController; run: Promise<void> } | null = null;
  const isRunning = (stop: AbortController): boolean => entering?.stop === stop;
  const enter = (begin: (onCode: (c: SignInCode) => void, signal: AbortSignal) => Promise<boolean>): Promise<void> => {
    if (entering) return entering.run;
    const stop = new AbortController();
    const show = (c: Connecting): void => {
      if (!stop.signal.aborted) connecting.set(c);
    };
    const run = (async () => {
      try {
        if (await begin((code) => show({ isOn: true, code }), stop.signal)) {
          stop.signal.throwIfAborted();
          await arrive(stop.signal);
        }
        show({ isOn: false });
      } catch (problem) {
        show({ isOn: false, problem });
      } finally {
        if (isRunning(stop)) entering = null;
      }
    })();
    entering = { stop, run };
    return run;
  };
  const leaveOff = (): void => {
    entering?.stop.abort();
    entering = null;
    connecting.set({ isOn: false });
  };

  return {
    account,
    signedOut,
    connecting,
    links,
    question,
    problems,
    stateOf,

    connect() {
      if (!entering) connecting.set({ isOn: true, code: null });
      return enter(async (onCode, signal) => {
        // Let in before, but it was never learned who it is.
        if (!(await signIn.resume(onCode, signal))) await signIn.signIn(onCode, signal);
        return true;
      });
    },

    async cancelConnect() {
      leaveOff();
      if (!get(account)) await signIn.signOut(); // the yes may have come just now
    },

    async disconnect() {
      leaveOff();
      account.set(null);
      signedOut.set(false);
      await local.del(ACCOUNT_KEY);
      await signIn.signOut();
      // What still waited is not to come weeks later.
      for (const [id, link] of Object.entries(store.all())) if (fieldOf(link, 'todo')) await store.change(id, { todo: null });
    },

    ask: (query, variables, signal) => reading(() => ask(query, variables, signal)),
    search: (words, signal) => reading(() => searchBooks(ask, words, signal)),
    editions: (id, signal) => reading(() => editionsOf(ask, id, signal)),

    async choose(bookId, match) {
      const isOther = fieldOf(store.get(bookId), 'match')?.id !== match.id;
      await store.change(bookId, { match, ...(isOther ? { there: { status: null }, todo: null, asked: null, sent: null } : { sent: null }), details: null });
      vain.delete(bookId);
      problem(bookId, null);
      saveSoon();
    },

    async removeMatch(bookId) {
      await store.change(bookId, { match: null, there: { status: null }, todo: null, asked: null, sent: null, details: null });
      problem(bookId, null);
      saveSoon();
    },

    look,

    async learn(bookId, anew = false) {
      const known = stateOf(store.get(bookId), undefined).details;
      if (!anew && known && time() - Date.parse(known.askedOn) < DETAILS_AGE_MS) return;
      const match = fieldOf(store.get(bookId), 'match');
      if (!match) return;
      const details = await reading(() => detailsOf(ask, match.id, match.edition?.id ?? null, now().toISOString().slice(0, 10)));
      await store.change(bookId, (l) => (isMatch(l, match.id) ? { details } : null));
      saveSoon();
    },

    async covers(bookId, kind, signal) {
      const match = fieldOf(store.get(bookId), 'match');
      if (!match || !get(account)) return [];
      const urls = new Set<string>();
      const editions = (await reading(() => editionsOf(ask, match.id, signal))).filter(({ imageUrl: url }) => url && !urls.has(url) && urls.add(url));
      const fits = (e: Edition): number => (e.format === kind ? 0 : 1);
      return editions
        .sort((a, b) => fits(a) - fits(b))
        .slice(0, MOST_COVERS)
        .map((e) => ({
          id: -e.id, // Open Library counts upwards
          title: match.title,
          ...(match.author ? { author: match.author } : {}),
          ...(e.year ? { year: e.year } : {}),
          thumbUrl: e.imageUrl!,
          imageUrl: e.imageUrl!,
        }));
    },

    async setStatus(bookId, shelf, alsoThere) {
      const finished = recordOf(bookId)?.finished ?? false;
      const user = alsoThere ? get(account) : null;
      if (shelf.status === READ ? !finished : shelf.status === READING && finished) await deps.markFinished(bookId, !finished);
      await store.change(bookId, (l) => {
        // Stars that still wait go along with what is said now.
        const waiting = shelf.status === READ ? fieldOf(l, 'todo')?.rating : undefined;
        const said = { ...(waiting ? { rating: waiting } : {}), ...shelf };
        return { asked: shelf.status, shelf: said, todo: user && { ...said, user: user.id } };
      });
      answered(bookId);
      if (!user) {
        saveSoon();
        return 'here';
      }
      try {
        await pushStatus(bookId);
        return 'sent';
      } catch (e) {
        if (!mayWorkLater(e)) throw e;
        return 'later';
      } finally {
        saveSoon();
      }
    },

    async dismiss() {
      const asked = get(question);
      if (!asked) return;
      await store.change(asked.bookId, { asked: asked.status });
      answered(asked.bookId);
      saveSoon();
    },

    async sendNow(bookId) {
      const result = await pushProgress(bookId, true);
      saveSoon();
      return result ?? 'nothing';
    },

    async setSending(bookId, on) {
      await store.change(bookId, { sending: on });
      if (on) sendRested(bookId);
      saveSoon();
    },

    moved(record) {
      const { bookId } = record;
      const wasFinished = lastFinished.get(bookId);
      lastFinished.set(bookId, record.finished);
      if (record.deviceId !== deps.deviceId && record.markedBy !== deps.deviceId) return;
      if (record.finished) {
        begun.delete(bookId);
        if (wasFinished !== true) void tell(bookId, READ);
        return;
      }
      if (get(news)[bookId] === READ) news.update(({ [bookId]: _, ...rest }) => rest);
      // Reset, or back at its start: that it was begun is no news any more.
      if (record.bookPositionMs <= 0 && get(news)[bookId] === READING) news.update(({ [bookId]: _, ...rest }) => rest);
      const first = begun.get(bookId);
      if (!first || record.bookPositionMs < first.ms) begun.set(bookId, { at: time(), ms: record.bookPositionMs });
      else if (time() - first.at >= READING_AFTER_MS && record.bookPositionMs > first.ms && get(news)[bookId] !== READING) {
        void tell(bookId, READING);
      }
      if (!seen.has(bookId) && canAsk(bookId)) {
        seen.add(bookId);
        void look(bookId).catch(() => seen.delete(bookId)); // it may be read there since
      }
      if (dueProgress(bookId)) rest(bookId);
    },

    load,

    sync,

    leave() {
      for (const bookId of [...resting.keys()]) sendRested(bookId);
    },

    stop() {
      for (const { timer } of resting.values()) clearTimeout(timer);
      resting.clear();
      leaveOff();
    },
  };
}
