/**
 * Plan 5: a book of the library is matched to one on hardcover.app; its status goes there when the reader says so, and
 * its progress by itself while it is being read there. What fails for want of a connection is sent later.
 */
import { derived, get, writable, type Readable } from 'svelte/store';
import type { ProgressRecord } from '../core/sync/records';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { KeyValueStore } from '../platform/types';
import { editionsOf, searchBooks } from '../core/hardcover/catalog';
import { createAsk, HardcoverError, mayWorkLater, type HardcoverProblem } from '../core/hardcover/client';
import { LinkStore } from '../core/hardcover/linkStore';
import { findEntry, putProgress, putShelf, shelfOf, whoAmI, type Account, type Sent } from '../core/hardcover/readerShelf';
import { changedAt, fieldOf, type Link } from '../core/hardcover/records';
import { createSignIn, SignInError, type SignInCode } from '../core/hardcover/signIn';
import { READ, READING, WANT, type Edition, type FoundBook, type Match, type Shelf, type Status } from '../core/hardcover/types';

export { HardcoverError, SignInError };
export { likelyEdition } from '../core/hardcover/catalog';
export { PAUSED, READ, READING, STOPPED, WANT } from '../core/hardcover/types';
export type { Account, Edition, FoundBook, HardcoverProblem, Link, Match, Shelf, SignInCode, Status };

const ACCOUNT_KEY = 'bard-hardcover-account';
/** Progress goes when the place has rested for so long, and while it doesn't, so often. */
const REST_MS = 60_000;
const EVERY_MS = 15 * 60_000;
/** Whoever only looks into a book isn't reading it. */
const READING_AFTER_MS = 60_000;
/** Less than this is no news. */
const STEP = 0.001;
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
}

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
  connect(onCode: (c: SignInCode) => void, signal: AbortSignal): Promise<void>;
  disconnect(): Promise<void>;
  search(words: string, signal?: AbortSignal): Promise<FoundBook[]>;
  editions(hardcoverId: number, signal?: AbortSignal): Promise<Edition[]>;
  /** Resolves once the match is stored. What Hardcover has of the book comes after it, if it can be asked. */
  choose(bookId: string, match: Match): Promise<void>;
  removeMatch(bookId: string): Promise<void>;
  /** Asks what Hardcover has of the book now: its status and days. Null: nothing. Rejects without an answer. */
  look(bookId: string): Promise<Shelf | null>;
  /** `alsoThere`: `later` when it could not be sent now. Rejects when Hardcover refuses it; Bard has the status then. */
  setStatus(bookId: string, shelf: Shelf, alsoThere: boolean): Promise<'here' | 'sent' | 'later'>;
  /** Not now: Hardcover stays as it is, and the question doesn't come again. */
  dismiss(): Promise<void>;
  /** Also when Hardcover is further on. Rejects when it can't be sent. */
  sendNow(bookId: string): Promise<Sent['result']>;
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
  const links = writable<Record<string, Link>>({});
  const problems = writable<Record<string, HardcoverProblem>>({});
  /** Books that were begun or finished here since Bard started. */
  const news = writable<Record<string, Status>>({});
  store.onChange(() => links.set(store.all()));

  const stateOf: Hardcover['stateOf'] = (link, record) => {
    const match = fieldOf(link, 'match') ?? null;
    const said = fieldOf(link, 'shelf') ?? null;
    let shelf = said;
    if (record?.finished) {
      if (said?.status !== READ) shelf = { status: READ };
    } else if (record && record.bookPositionMs > 0 && (!said || said.status === READ || (said.status === WANT && record.updatedAt > (changedAt(link, 'shelf') ?? '')))) {
      shelf = { status: READING };
    }
    return {
      match,
      shelf,
      there: fieldOf(link, 'there')?.status ?? null,
      waits: !!match && !!fieldOf(link, 'todo'),
      sending: fieldOf(link, 'sending') ?? true,
      sent: fieldOf(link, 'sent')?.fraction ?? null,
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
      if (fieldOf(link, 'there')?.status === READING && openQuestion(link, READ) && $records[bookId]?.finished && $library.books[bookId]) return { bookId, status: READ };
    }
    return null;
  });

  const lost = async (): Promise<void> => {
    account.set(null);
    signedOut.set(true);
    await local.del(ACCOUNT_KEY).catch(() => {});
  };
  /** One request after the other, so that two for one book never cross. */
  let line: Promise<unknown> = Promise.resolve();
  const inLine = <T>(fn: (user: Account) => Promise<T>): Promise<T> => {
    const run = line.then(async () => {
      const user = get(account);
      if (!user) throw new HardcoverError('signin');
      try {
        return await fn(user);
      } catch (e) {
        if (e instanceof HardcoverError && e.why === 'signin') await lost();
        throw e;
      }
    });
    line = run.catch(() => {});
    return run;
  };

  const problem = (bookId: string, e: unknown): void => {
    problems.update(({ [bookId]: _, ...rest }) => (e === null ? rest : { ...rest, [bookId]: e instanceof HardcoverError ? e.why : 'offline' }));
  };

  /** Sends the status that waits. */
  const pushStatus = (bookId: string): Promise<void> =>
    inLine(async (user) => {
      const link = store.get(bookId);
      const [match, todo] = [fieldOf(link, 'match'), fieldOf(link, 'todo')];
      if (!match || !todo) return;
      const at = changedAt(link, 'todo');
      const done = (more: Parameters<LinkStore['change']>[1]): Promise<void> =>
        // Not when something else was chosen meanwhile.
        store.change(bookId, (l) => ({ ...(typeof more === 'function' ? more(l) : more), ...(changedAt(l, 'todo') === at ? { todo: null } : {}) }));
      try {
        const entry = await putShelf(ask, user.id, match, todo);
        const before = fieldOf(link, 'there')?.status;
        await done({ there: { status: entry.status }, ...(before === entry.status ? {} : { sent: null }) });
        problem(bookId, null);
      } catch (e) {
        problem(bookId, e);
        if (!mayWorkLater(e)) await done({});
        throw e;
      }
    });

  /** How far the book is, if Hardcover should hear it without being asked. */
  const dueProgress = (bookId: string): Reached | null => {
    const link = store.get(bookId);
    const record = recordOf(bookId);
    const { match, there, sending, sent } = stateOf(link, record);
    if (!get(account) || !match || !sending || there !== READING || fieldOf(link, 'todo') || !record || record.finished) return null;
    const reached = deps.reached(record);
    return reached && reached.fraction - (sent ?? 0) >= STEP ? reached : null;
  };
  const pushProgress = (bookId: string, byHand: boolean): Promise<Sent['result'] | null> =>
    inLine(async (user) => {
      const record = recordOf(bookId);
      const match = fieldOf(store.get(bookId), 'match');
      const reached = byHand ? record && deps.reached(record) : dueProgress(bookId);
      if (!match || !reached) return null;
      try {
        const { result, entry } = await putProgress(ask, user.id, match, reached, byHand);
        await store.change(bookId, { there: { status: entry?.status ?? null }, ...(result === 'elsewhere' ? {} : { sent: { fraction: reached.fraction } }) });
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
  const sendAll = (): Promise<void> =>
    (sending ??= (async () => {
      if (!get(account)) return;
      const all = Object.keys(store.all());
      const jobs = [
        ...all.filter((id) => stateOf(store.get(id), undefined).waits).map((id) => () => pushStatus(id)),
        ...all.filter((id) => dueProgress(id)).map((id) => () => pushProgress(id, false)),
      ].slice(0, AT_ONCE);
      for (const job of jobs) {
        try {
          await job();
        } catch (e) {
          if (mayWorkLater(e)) return; // the others would fail in the same way
        }
      }
      if (jobs.length > 0) saveSoon();
    })().finally(() => (sending = null)));

  let loaded: Promise<void> | null = null;
  const load = (): Promise<void> =>
    (loaded ??= (async () => {
      if (await signIn.isSignedIn()) account.set((await local.get<Account>(ACCOUNT_KEY)) ?? null);
      await store.load();
    })().catch((e: unknown) => {
      loaded = null;
      throw e;
    }));

  const look: Hardcover['look'] = (bookId) =>
    inLine(async (user) => {
      const match = fieldOf(store.get(bookId), 'match');
      if (!match) return null;
      const entry = await findEntry(ask, user.id, match.id);
      const status = entry?.status ?? null;
      await store.change(bookId, (l) => (fieldOf(l, 'match')?.id !== match.id || (fieldOf(l, 'there') && fieldOf(l, 'there')!.status === status) ? null : { there: { status } }));
      return entry && shelfOf(entry);
    });

  return {
    account,
    signedOut,
    links,
    question,
    problems,
    stateOf,

    async connect(onCode, signal) {
      await signIn.signIn(onCode, signal);
      const user = await whoAmI(ask).catch(async (e: unknown) => {
        await signIn.signOut();
        throw e;
      });
      await local.set(ACCOUNT_KEY, user);
      account.set(user);
      signedOut.set(false);
      problems.set({});
      void sendAll();
    },

    async disconnect() {
      account.set(null);
      signedOut.set(false);
      await local.del(ACCOUNT_KEY);
      await signIn.signOut();
    },

    search: (words, signal) => searchBooks(ask, words, signal).catch(async (e: unknown) => {
      if (e instanceof HardcoverError && e.why === 'signin') await lost();
      throw e;
    }),
    editions: (id, signal) => editionsOf(ask, id, signal),

    async choose(bookId, match) {
      const isOther = fieldOf(store.get(bookId), 'match')?.id !== match.id;
      await store.change(bookId, { match, ...(isOther ? { there: { status: null }, todo: null, asked: null, sent: null } : { sent: null }) });
      problem(bookId, null);
      saveSoon();
    },

    async removeMatch(bookId) {
      await store.change(bookId, { match: null, there: { status: null }, todo: null, asked: null, sent: null });
      problem(bookId, null);
      saveSoon();
    },

    look,

    async setStatus(bookId, shelf, alsoThere) {
      const finished = recordOf(bookId)?.finished ?? false;
      const answered = { asked: shelf.status, shelf, todo: alsoThere ? shelf : null };
      await store.change(bookId, answered);
      if (shelf.status === READ ? !finished : shelf.status === READING && finished) await deps.markFinished(bookId, !finished);
      if (!alsoThere) {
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
      saveSoon();
    },

    async sendNow(bookId) {
      const result = await pushProgress(bookId, true);
      saveSoon();
      return result ?? 'no-length';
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
        if (wasFinished !== true) news.update((n) => ({ ...n, [bookId]: READ }));
        return;
      }
      if (get(news)[bookId] === READ) news.update(({ [bookId]: _, ...rest }) => rest);
      const first = begun.get(bookId);
      if (!first) begun.set(bookId, { at: time(), ms: record.bookPositionMs });
      else if (time() - first.at >= READING_AFTER_MS && record.bookPositionMs > first.ms && get(news)[bookId] !== READING) {
        news.update((n) => ({ ...n, [bookId]: READING }));
      }
      if (dueProgress(bookId)) rest(bookId);
    },

    load,

    async sync() {
      await load().catch(() => {});
      if (deps.hasDrive()) await store.sync();
      await sendAll();
    },

    leave() {
      for (const bookId of [...resting.keys()]) sendRested(bookId);
    },

    stop() {
      for (const { timer } of resting.values()) clearTimeout(timer);
      resting.clear();
    },
  };
}
