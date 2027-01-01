/**
 * Asking for the text of an audiobook from a device that can't write it: one small file for each book in Drive
 * (`transcript-asks/<book id>.json`). The Windows app looks there every few minutes, puts the book in its queue, says in
 * the same file how far it is, and deletes it once the text is there. Whoever deletes it before that calls it off.
 */
import { get, readonly, writable, type Readable } from 'svelte/store';
import { inTime } from '../core/drive/timeLimit';
import { ASKS_FOLDER } from '../core/spoken/record';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { Library } from '../core/types';
import type { KeyValueStore, ScribeTrouble } from '../platform/types';
import type { Writer } from './spoken';

/** What the PC says. */
export interface Answer {
  /** Of which PC. */
  deviceId: string;
  device: string;
  at: string;
  /** 0 to 1; null while other books come first, or the model is loaded. */
  part: number | null;
  /** It waits, or has given up (`isOver`). */
  why?: ScribeTrouble;
  isOver?: true;
}
export interface Ask {
  askedAt: string;
  /** Null: no PC has seen it yet. */
  answer: Answer | null;
}

export interface SpokenAsks {
  /** By book id. */
  all: Readable<Record<string, Ask>>;
  /** Also without a connection: then it is sent later. */
  ask(bookId: string): Promise<void>;
  cancel(bookId: string): Promise<void>;
  /** One exchange with Drive at a time. Never rejects. */
  sync(): Promise<void>;
  stop(): void;
}

const LOCAL = 'spoken-asks';
const TAKEN = 'spoken-asks-taken';
const LIMIT_MS = 15_000;
/** How often the PC looks, and says how far it is. */
export const LOOK_EVERY_MS = 2 * 60_000;
/** Another PC that said nothing for so long has been switched off. */
const SILENT_MS = 60 * 60_000;

interface Mine {
  asks: Record<string, Ask & { version: string | null }>;
  /** Changed here, and not in Drive yet. */
  toSend: string[];
  toDelete: string[];
}

const nameOf = (bookId: string): string => `${ASKS_FOLDER}${bookId}.json`;
const isDict = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isText = (x: unknown): x is string => typeof x === 'string';

export function parseAsk(text: string): Ask | null {
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isDict(d) || d.schemaVersion !== 1 || !isText(d.askedAt) || Number.isNaN(Date.parse(d.askedAt))) return null;
  const a = d.answer;
  const isGood = isDict(a) && isText(a.deviceId) && isText(a.device) && isText(a.at) && !Number.isNaN(Date.parse(a.at));
  return {
    askedAt: d.askedAt,
    answer: isGood
      ? {
          deviceId: a.deviceId as string,
          device: a.device as string,
          at: a.at as string,
          part: typeof a.part === 'number' && a.part >= 0 && a.part <= 1 ? a.part : null,
          ...(isText(a.why) ? { why: a.why as ScribeTrouble } : {}),
          ...(a.isOver === true ? { isOver: true as const } : {}),
        }
      : null,
  };
}

export function createSpokenAsks(deps: {
  local: KeyValueStore;
  remote: AppDataStore;
  hasDrive(): boolean;
  now(): Date;
  device: { id: string; name: string };
  library: Readable<Library>;
  /** Whether a book is written down to its end, as far as this device knows. */
  isWhole(bookId: string): Promise<boolean>;
  /** In the Windows app: it does what is asked. */
  writer?: Writer;
}): SpokenAsks {
  const { local, remote, writer } = deps;
  let mine: Mine = { asks: {}, toSend: [], toDelete: [] };
  /** On the PC: the books it took on, and when they were asked for. */
  let taken: Record<string, string> = {};
  const all = writable<Record<string, Ask>>({});

  const keep = (next: Mine): Promise<void> => {
    mine = next;
    all.set(Object.fromEntries(Object.entries(mine.asks).map(([id, { askedAt, answer }]) => [id, { askedAt, answer }])));
    return local.set(LOCAL, mine).catch(() => {});
  };
  const keepTaken = (next: Record<string, string>): Promise<void> => {
    taken = next;
    return local.set(TAKEN, taken).catch(() => {});
  };
  const without = <T>(from: Record<string, T>, id: string): Record<string, T> => Object.fromEntries(Object.entries(from).filter(([key]) => key !== id));
  const loaded = Promise.all([
    local.get<Mine>(LOCAL).then((m) => m && keep({ asks: m.asks ?? {}, toSend: m.toSend ?? [], toDelete: m.toDelete ?? [] })),
    writer && local.get<Record<string, string>>(TAKEN).then((t) => void (taken = t ?? {})),
  ]).catch(() => {});

  const put = (bookId: string, { askedAt, answer }: Ask): Promise<{ version: string }> =>
    inTime(() => remote.put(nameOf(bookId), JSON.stringify({ schemaVersion: 1, askedAt, answer })), LIMIT_MS);
  const drop = async (bookId: string): Promise<void> => {
    await keep({ asks: without(mine.asks, bookId), toSend: mine.toSend.filter((id) => id !== bookId), toDelete: [...new Set([...mine.toDelete, bookId])] });
  };

  /** Missing in Drive's list once may be a mistake of the list. */
  const doubted = new Set<string>();

  async function exchange(): Promise<void> {
    await loaded;
    if (!deps.hasDrive()) return;
    await sendDeletions();
    for (const bookId of mine.toSend) {
      const ask = mine.asks[bookId];
      if (!ask) continue;
      const { version } = await put(bookId, ask);
      if (mine.asks[bookId] !== ask) continue; // another word of this device came meanwhile
      await keep({ ...mine, asks: { ...mine.asks, [bookId]: { ...ask, version } }, toSend: mine.toSend.filter((id) => id !== bookId) });
    }
    const files = await inTime(() => remote.list(ASKS_FOLDER), LIMIT_MS);
    const there = new Map(files.map(({ name, version }) => [name.slice(ASKS_FOLDER.length).replace(/\.json$/, ''), version]));
    for (const [bookId, version] of there) {
      if (mine.asks[bookId]?.version === version || mine.toSend.includes(bookId) || mine.toDelete.includes(bookId)) continue;
      const file = await inTime(() => remote.get(nameOf(bookId)), LIMIT_MS);
      const ask = file && parseAsk(file.text);
      if (ask && !mine.toSend.includes(bookId) && !mine.toDelete.includes(bookId)) await keep({ ...mine, asks: { ...mine.asks, [bookId]: { ...ask, version: file.version } } });
    }
    for (const bookId of Object.keys(mine.asks)) {
      if (there.has(bookId)) doubted.delete(bookId);
      else if (mine.toSend.includes(bookId)) continue;
      else if (doubted.delete(bookId)) await keep({ ...mine, asks: without(mine.asks, bookId) });
      else doubted.add(bookId);
    }
    if (writer) await serve(writer);
  }

  /** What the PC makes of it. */
  async function serve(w: Writer): Promise<void> {
    for (const bookId of Object.keys(taken)) {
      if (mine.asks[bookId]) continue;
      // Called off.
      await keepTaken(without(taken, bookId));
      if (get(w.queue).includes(bookId)) await w.drop(bookId);
    }
    for (const [bookId, ask] of Object.entries(mine.asks)) {
      if (!get(deps.library).books[bookId]) continue; // not read yet, or of a folder that isn't chosen here
      const other = ask.answer && ask.answer.deviceId !== deps.device.id && !ask.answer.isOver ? ask.answer : null;
      if (other && deps.now().getTime() - Date.parse(other.at) < SILENT_MS) continue;
      if (await deps.isWhole(bookId)) {
        await keepTaken(without(taken, bookId));
        await drop(bookId);
      } else if (taken[bookId] !== ask.askedAt) {
        await keepTaken({ ...taken, [bookId]: ask.askedAt });
        if (!get(w.queue).includes(bookId)) await w.add(bookId);
      } else if (!get(w.queue).includes(bookId) && !get(w.failed)[bookId]) {
        // Stopped or deleted at the PC. One that failed stays, to say so; after a restart that is all that is known of it.
        if (ask.answer?.isOver) continue;
        await keepTaken(without(taken, bookId));
        await drop(bookId);
        continue;
      }
      // One that is missing in Drive may be called off: an answer would bring it back.
      if (mine.asks[bookId] && !doubted.has(bookId)) await answer(w, bookId);
    }
    await sendDeletions();
  }

  async function answer(w: Writer, bookId: string): Promise<void> {
    const ask = mine.asks[bookId]!;
    const step = get(w.step);
    const over = get(w.failed)[bookId];
    const why = over ?? (step.is === 'waiting' ? step.why : step.is === 'stuck' ? 'model' : undefined);
    const part = step.is === 'writing' && step.bookId === bookId ? Math.floor(step.part * 100) / 100 : null;
    const old = ask.answer;
    if (old && old.deviceId === deps.device.id && old.part === part && old.why === why && !!old.isOver === !!over && deps.now().getTime() - Date.parse(old.at) < SILENT_MS / 3) return;
    const next: Answer = { deviceId: deps.device.id, device: deps.device.name, at: deps.now().toISOString(), part, ...(why ? { why } : {}), ...(over ? { isOver: true as const } : {}) };
    // Not kept for later: by then it may have been called off, and would come back.
    const { version } = await put(bookId, { ...ask, answer: next });
    if (mine.asks[bookId] === ask) await keep({ ...mine, asks: { ...mine.asks, [bookId]: { ...ask, answer: next, version } } });
  }
  async function sendDeletions(): Promise<void> {
    for (const bookId of mine.toDelete) {
      await inTime(() => remote.del(nameOf(bookId)), LIMIT_MS);
      await keep({ ...mine, toDelete: mine.toDelete.filter((id) => id !== bookId) });
    }
  }

  let running: Promise<void> | null = null;
  const sync = (): Promise<void> => {
    running ??= exchange()
      .catch((err: unknown) => console.warn('bard spoken: could not exchange what was asked for:', err))
      .finally(() => (running = null));
    return running;
  };
  /** One that runs may have looked before the change. */
  const syncAfter = (): void => void (running ?? Promise.resolve()).then(sync);

  const timer = writer && setInterval(() => void sync(), LOOK_EVERY_MS);
  // Written, stopped or failed: whoever asked should know soon.
  const stopQueue = writer?.queue.subscribe((queue) => {
    if (Object.keys(taken).some((id) => !queue.includes(id))) syncAfter();
  });
  const online = (): void => void sync();
  globalThis.addEventListener?.('online', online);
  return {
    all: readonly(all),
    async ask(bookId) {
      await loaded;
      await keep({ asks: { ...mine.asks, [bookId]: { askedAt: deps.now().toISOString(), answer: null, version: null } }, toSend: [...new Set([...mine.toSend, bookId])], toDelete: mine.toDelete.filter((id) => id !== bookId) });
      syncAfter();
    },
    async cancel(bookId) {
      await loaded;
      await drop(bookId);
      syncAfter();
    },
    sync,
    stop() {
      clearInterval(timer);
      stopQueue?.();
      globalThis.removeEventListener?.('online', online);
    },
  };
}
