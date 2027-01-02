/**
 * Plan 8: explains a sentence of an ebook from what stands before it, with the reader's own key for Gemini or
 * Claude, tells where the story was when they come back after weeks, and what an earlier book of a series told. Nothing is asked without a key. Nothing after the sentence is sent, and no note of a part that isn't read to its end.
 */
import { derived, get, readonly, writable, type Readable } from 'svelte/store';
import { AskError, type Asker, type AskWhy, type Provider } from '../core/explain/asking';
import { createClaude, HAIKU } from '../core/explain/claude';
import { createGemini, FLASH_LITE, type UsedUp } from '../core/explain/gemini';
import { looksLike, NO_KEYS, parseKeys, secretOf, settled, type Keys } from '../core/explain/keys';
import { fitNotes, MOST_BEFORE, MOST_SCENES, notesFor, questionFor, wholeText, type Material } from '../core/explain/prompts';
import { refusal, refusedBy, type Explained, type Model, type Note, type Talk, type Turn } from '../core/explain/records';
import { scenesFor } from '../core/explain/scenes';
import { ExplainStore } from '../core/explain/store';
import { sentenceIn, SHORTEST, stretchesOf, unmet, Words, type Piece } from '../core/explain/text';
import { BadZipError } from '../core/epub/zip';
import { bodyOf, idle, plainText } from '../core/reading/bookText';
import { NotOnDeviceError, type EbookFiles } from '../core/reading/ebookFiles';
import type { Chapter, TextPlace } from '../core/reading/units';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { KeyValueStore, SecretStore } from '../platform/types';
import { runPool } from './pool';
import type { TocItem } from './reading';

/** What a question needs of a book. */
export interface BookToTell {
  book: { id: string };
  files: Pick<EbookFiles, 'text'>;
  chapters: Readable<{ list: Chapter[] }>;
  toc: Readable<Array<Pick<TocItem, 'title' | 'place' | 'isLoose'>>>;
  language?: string;
  /** The text of an audiobook, written down by ear: names in it can be misspelt. */
  isHeard?: true;
}

export type { Talk, Turn } from '../core/explain/records';
export type { Provider } from '../core/explain/asking';
export { AskError };
/** The small ones, which answer when the large one can't. */
export const isSmall = (model: Model | undefined): boolean => model === FLASH_LITE || model === HAIKU;
export const providerOf = (model: Model): Provider => (model.startsWith('claude') ? 'claude' : 'gemini');

/** `text`: the book's own isn't here. `spoiler`: the answer had something that the reader hasn't met. */
export type ExplainWhy = AskWhy | 'text' | 'spoiler';
export type ExplainStep =
  | { is: 'rest' }
  | { is: 'reading' }
  /** Going through what isn't in the notes yet. */
  | { is: 'notes'; done: number; of: number }
  | { is: 'asking'; who: Provider }
  /** They want a moment between two questions. */
  | { is: 'waiting'; who: Provider }
  | { is: 'failed'; why: ExplainWhy; who: Provider };

/** One sentence, and what was asked about it. */
export interface Explaining {
  /** '' for a recap, and for the story of a book. */
  sentence: string;
  place: TextPlace;
  /** How far the sentence goes, in units. */
  length: number;
  turns: Readable<Turn[]>;
  step: Readable<ExplainStep>;
  /** Never rejects: `step` tells. It goes on when nobody looks any more. */
  ask(question: string): Promise<void>;
  /** A question that has no answer, once more: the one that was asked at this time, else the latest. */
  again(at?: string): Promise<void>;
}

export interface Explain {
  hasKey: Readable<boolean>;
  /** Whose keys are here. */
  keys: Readable<Record<Provider, boolean>>;
  /** Who is asked. */
  provider: Readable<Provider>;
  /** Reads whether there is a key. Never rejects. */
  load(): Promise<void>;
  /** Asks them whether it is one, then keeps it on this device and asks them from now on. Rejects with `AskError`, or when it can't be kept. */
  setKey(provider: Provider, key: string): Promise<void>;
  /** From now on these are asked, if there is a key for them. */
  use(provider: Provider): Promise<void>;
  forgetKey(provider: Provider): Promise<void>;
  /** The key itself, for another device of the listener's. */
  keyText(provider: Provider): Promise<string | null>;
  /** At the sign-out. */
  forgetKeys(): Promise<void>;
  /** The sentence at this place. What is known of it shows at once; else they are asked. Rejects when the text isn't here. */
  open(book: BookToTell, place: TextPlace, language: string): Promise<Explaining>;
  /** The story up to this place, which is not in it. Otherwise as `open`. */
  recap(book: BookToTell, place: TextPlace, language: string): Promise<Explaining>;
  /**
   * The story of a book that was read to its end, for the next one of its series. What is known of it shows without its
   * text; else `load` gets that. Never rejects: `step` tells.
   */
  story(bookId: string, load: () => Promise<BookToTell>): Explaining;
  /** The reader has turned to this place: a chapter that is finished gets its note. */
  readTo(book: BookToTell, place: TextPlace): void;
}

export interface ExplainDeps {
  fetchFn: typeof fetch;
  secret: SecretStore;
  local: KeyValueStore;
  remote: AppDataStore;
  /** Whether Drive can be asked now. */
  hasDrive(): boolean;
  now(): Date;
  sleep?(ms: number): Promise<void>;
}

const USED_UP = 'explain-used-up';
/** For what another device has asked already. */
const DRIVE_MS = 5_000;
/** In characters of Latin script. Over 100,000 tokens Claude's small model costs five times as much. */
const BATCH = 200_000;
/** One of these takes as many tokens as a word of four letters. */
const weightOf = (text: string): number => text.length + 3 * (text.match(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/gu)?.length ?? 0);
/** Notes for more parts than this take too long. */
const BATCH_PARTS = 25;
const BATCHES_AT_ONCE = 3;
/** Requests to find the parts that they won't have. */
const MOST_SPLITS = 12;
/** Characters that are gone through at once, on a device that may be slow. */
const AT_ONCE = 100_000;
/** More missing than this waits for the first question: somebody may only be looking around in the book. */
const MOST_UNASKED = 2;
const NEAR = 1_500;
/** Before the first of the contents. */
const BEGINNING = 'Beginning';
/** Shorter ones come more than once in a book. */
const OWN_SENTENCE = 40;

/** Without the places where a word may break, and without the number of a footnote behind a word ("bell1"). */
const clean = (text: string): string => text.replaceAll('\u00ad', '').replace(/(\p{Ll}{3}[.,;:!?”’"]*)\d{1,3}(?![\p{L}\d])/gu, '$1');

/** Tells sentences at one place apart, when the file has changed or another device ends them elsewhere. */
const shortHash = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
};

interface ChapterText {
  text: string;
  /** Of each character. Packed: a book has a million of them. */
  units: Uint32Array;
}

/** The chapters of a book as text, each read once. */
class BookText {
  private readonly chapters = new Map<number, Promise<ChapterText>>();
  constructor(private readonly book: BookToTell) {}

  /** Rejects with NotOnDeviceError. A damaged one is empty, as it is for the page. */
  chapter(i: number): Promise<ChapterText> {
    let known = this.chapters.get(i);
    if (!known) {
      const path = get(this.book.chapters).list[i]!.path;
      known = this.book.files.text(path).then(
        (source) => {
          try {
            const { text, units } = plainText(bodyOf(source, path));
            return { text, units: Uint32Array.from(units) };
          } catch {
            return NOTHING;
          }
        },
        (err: unknown) => {
          if (err instanceof BadZipError) return NOTHING;
          // Whatever it is, it may pass: taken for an empty chapter, it would move all that follows.
          throw err instanceof NotOnDeviceError ? err : new NotOnDeviceError();
        },
      );
      this.chapters.set(i, known);
      known.catch(() => this.chapters.delete(i));
    }
    return known;
  }

  /** As above, in a moment when the page has nothing else to do, if it takes work. */
  private async inPeace(i: number): Promise<ChapterText> {
    if (!this.chapters.has(i)) await idle();
    return this.chapter(i);
  }

  /** The chapters before this one, one after another. */
  async before(chapter: number): Promise<SoFar> {
    const { list } = get(this.book.chapters);
    const starts: number[] = [];
    const numbers: number[] = [];
    const units: Uint32Array[] = [];
    const texts: string[] = [];
    let length = 0;
    for (let i = 0; i < chapter; i++) {
      if (!list[i]!.units) continue; // notes and the like, outside the reading order
      const { text, units: its } = await this.inPeace(i);
      starts.push(length);
      numbers.push(i);
      units.push(its);
      texts.push(text, '\n');
      length += text.length + 1;
    }
    return { text: texts.join(''), starts: [...starts, length], numbers, units };
  }

  /** What comes after this chapter, as far as it can be had. */
  async after(chapter: number): Promise<string> {
    const { list } = get(this.book.chapters);
    const texts: string[] = [];
    for (let i = chapter + 1; i < list.length; i++) texts.push((await this.inPeace(i).catch(() => NOTHING)).text);
    return texts.join('\n');
  }
}

const NOTHING: ChapterText = { text: '', units: new Uint32Array() };

/** The text up to a place. */
interface SoFar {
  text: string;
  /** Where each of its chapters begins, and where the whole ends unless the last one is still being read. */
  starts: number[];
  /** Which chapters of the book they are. */
  numbers: number[];
  units: Uint32Array[];
}

/** Where the text for a question comes from, and how far it goes. */
interface Source {
  book: BookToTell;
  place: TextPlace;
  piece: Piece;
  chapter: ChapterText;
  language: string;
}
interface Asking {
  kind: 'sentence' | 'recap' | 'story';
  bookId: string;
  id: string;
  sentence: string;
  place: TextPlace;
  source(): Promise<Source>;
  /** What was asked elsewhere. */
  fromDrive(): Promise<void>;
}

export function createExplain(deps: ExplainDeps): Explain {
  const { secret, local, now } = deps;
  const keys = writable<Keys>(NO_KEYS);
  const hasKey = derived(keys, (k) => !!k[k.use]);
  const provider = derived(keys, (k) => k.use);
  const store = new ExplainStore(deps);
  const usedUp: UsedUp = {
    get: async () => (await local.get<Awaited<ReturnType<UsedUp['get']>>>(USED_UP).catch(() => undefined)) ?? {},
    set: (until) => local.set(USED_UP, until),
  };
  const keyOfTheirs = (who: Provider) => async (): Promise<string | null> => parseKeys(await secret.read())[who] ?? null;
  const askers: Record<Provider, Asker<Model>> = {
    gemini: createGemini({ fetchFn: deps.fetchFn, key: keyOfTheirs('gemini'), usedUp, now: () => now().getTime(), sleep: deps.sleep }),
    claude: createClaude({ fetchFn: deps.fetchFn, key: keyOfTheirs('claude'), sleep: deps.sleep }),
  };
  /** One change after another: each begins with what is kept. */
  let changing: Promise<unknown> = Promise.resolve();
  let signOuts = 0;
  const changeKeys = (change: (keys: Keys) => Keys): Promise<void> => {
    const run = changing.then(async () => {
      const next = settled(change(parseKeys(await secret.read())));
      await secret.write(secretOf(next));
      keys.set(next);
    });
    changing = run.catch(() => {});
    return run;
  };
  const texts = new WeakMap<BookToTell, BookText>();
  const textOf = (book: BookToTell): BookText => {
    let text = texts.get(book);
    if (!text) texts.set(book, (text = new BookText(book)));
    return text;
  };
  /** One file can hold several chapters: the title of one that comes later in it says too much. */
  const whereIs = (book: BookToTell, { chapter, unit }: TextPlace): string => {
    const item = get(book.toc).filter((t) => !t.isLoose && (t.place.chapter < chapter || (t.place.chapter === chapter && t.place.unit <= unit))).at(-1);
    return item?.title ?? BEGINNING;
  };
  /** Books whose exchange with Drive failed. */
  const unsent = new Set<string>();
  const send = async (bookId: string): Promise<void> => {
    unsent.add(bookId);
    if (!deps.hasDrive()) return;
    try {
      await store.sync(bookId);
      unsent.delete(bookId);
    } catch (err) {
      console.warn('bard explain: could not exchange with Drive:', err);
    }
  };
  globalThis.addEventListener?.('online', () => unsent.forEach((bookId) => void send(bookId)));

  // ---- notes on the story so far

  /** What one won't have, the other may. */
  const isWanted = (who: Provider, note: Note | undefined): boolean => {
    const by = note && refusedBy(note);
    return !note || (!!by && by !== 'both' && by !== who);
  };
  /** One at a time per book: a question waits for the note that is being made, and doesn't make it again. */
  const making = new Map<string, Promise<unknown>>();
  const labelOf = (book: BookToTell, { starts, numbers, units }: SoFar, { from, to }: Piece): string => {
    const at = (offset: number): TextPlace => {
      const i = Math.max(0, numbers.filter((_, n) => starts[n]! <= offset).length - 1);
      const its = units[i]!;
      return { chapter: numbers[i]!, unit: its[Math.min(offset - starts[i]!, its.length - 1)] ?? 0 };
    };
    const [first, last] = [whereIs(book, at(from)), whereIs(book, at(to - 1))];
    return first === last || first === BEGINNING ? last : `${first} to ${last}`; // a title page is no place of its own
  };
  const keyOf = ({ from, to }: Piece): string => `${from}-${to}`;

  /** Resolves with whether all are there now. Rejects when asking is of no use: no key, no connection. */
  function makeNotes(who: Provider, book: BookToTell, soFar: SoFar, pieces: Piece[], { most = Infinity, onProgress }: { most?: number; onProgress?(done: number, of: number): void } = {}): Promise<boolean> {
    const bookId = book.book.id;
    const run = (making.get(bookId) ?? Promise.resolve()).then(async () => {
      const { notes } = await store.read(bookId);
      const missing = pieces.filter((p) => isWanted(who, notes[keyOf(p)]));
      if (!missing.length) return true;
      if (missing.length > most) return false;
      const batches: Piece[][] = [];
      let room = 0;
      for (const piece of missing) {
        const length = weightOf(soFar.text.slice(piece.from, piece.to));
        if (length > room || !batches.length || batches.at(-1)!.length >= BATCH_PARTS) {
          batches.push([]);
          room = BATCH;
        }
        batches.at(-1)!.push(piece);
        room -= length;
      }
      let done = 0;
      let failed = 0;
      let useless: AskError | null = null;
      const splits = { left: MOST_SPLITS };
      onProgress?.(done, batches.length);
      await runPool(batches, BATCHES_AT_ONCE, async (batch) => {
        if (useless) return;
        try {
          failed += await noteBatch(who, book, soFar, batch, splits);
        } catch (err) {
          if (!(err instanceof AskError)) throw err;
          failed += batch.length;
          if (['key', 'offline', 'place', 'used-up', 'credit'].includes(err.why)) useless = err;
        }
        onProgress?.(++done, batches.length);
      });
      void send(bookId);
      // Else the question can still be asked: of the larger model, and from the scenes alone.
      if (useless && ['key', 'place'].includes((useless as AskError).why)) throw useless;
      return failed === 0;
    });
    making.set(bookId, run.catch(() => {}));
    return run;
  }

  /** Resolves with how many are missing still. */
  async function noteBatch(who: Provider, book: BookToTell, soFar: SoFar, batch: Piece[], splits: { left: number }): Promise<number> {
    const told = batch.map((p) => ({ where: labelOf(book, soFar, p), text: clean(soFar.text.slice(p.from, p.to)) }));
    try {
      const { answer } = await askers[who].ask({ ...notesFor(told, book.isHeard), patienceMs: 65_000 });
      await store.change(book.book.id, (all) => ({ ...all, notes: { ...all.notes, ...Object.fromEntries([...answer].map(([i, note]) => [keyOf(batch[i]!), note])) } }));
      return batch.length - answer.size;
    } catch (err) {
      if (!(err instanceof AskError) || err.why !== 'blocked') throw err;
      if (batch.length > 1) {
        if (splits.left <= 0) return batch.length;
        splits.left -= 2;
        const half = Math.ceil(batch.length / 2);
        return (await noteBatch(who, book, soFar, batch.slice(0, half), splits)) + (await noteBatch(who, book, soFar, batch.slice(half), splits));
      }
      // They won't have this part: it isn't asked for again and again.
      await store.change(book.book.id, (all) => ({ ...all, notes: { ...all.notes, [keyOf(batch[0]!)]: refusal(isWanted(who, all.notes[keyOf(batch[0]!)]) && all.notes[keyOf(batch[0]!)] ? 'both' : who) } }));
      return 0;
    }
  }

  const readAt = new WeakMap<BookToTell, number>();
  async function noteFinished(book: BookToTell, chapter: number): Promise<void> {
    if (!get(hasKey) || navigator.onLine === false || !get(book.chapters).list[chapter]?.units) return;
    // About as many notes as there are chapters. When too many are missing, no text need be read for nothing.
    const expected = get(book.chapters).list.slice(0, chapter).filter((c) => c.units > 2 * SHORTEST).length;
    const { notes } = await store.read(book.book.id);
    if (expected - Object.keys(notes).length > MOST_UNASKED + 1) return;
    const soFar = await textOf(book).before(chapter);
    await makeNotes(get(provider), book, soFar, stretchesOf(soFar.text, soFar.starts), { most: MOST_UNASKED });
  }

  // ---- a sentence

  const talking = new WeakMap<BookToTell, Map<string, Explaining>>();
  const synced = new WeakMap<BookToTell, Promise<void>>();
  /** Once for each time that a book is opened: what was asked elsewhere, and what couldn't be sent the last time. */
  const fromDrive = (book: BookToTell): Promise<void> => {
    let exchange = synced.get(book);
    if (!exchange && deps.hasDrive()) synced.set(book, (exchange = send(book.book.id)));
    return exchange ?? Promise.resolve();
  };

  async function open(book: BookToTell, place: TextPlace, language: string): Promise<Explaining> {
    const { text, units } = await textOf(book).chapter(place.chapter);
    if (!text.trim()) throw new NotOnDeviceError();
    const found = units.findIndex((u) => u >= place.unit);
    const at = found < 0 ? text.length - 1 : found;
    const piece = sentenceIn(text, at, language);
    const start = units[piece.from] ?? place.unit;
    return talk(book, `${place.chapter}:${start}:${shortHash(text.slice(piece.from, piece.to))}`, { chapter: place.chapter, unit: start }, piece, { text, units }, language, false);
  }

  async function recap(book: BookToTell, place: TextPlace, language: string): Promise<Explaining> {
    const chapter = await textOf(book).chapter(place.chapter); // a picture has no text, and that is fine here
    const found = chapter.units.findIndex((u) => u >= place.unit);
    const at = found < 0 ? chapter.text.length : found;
    return talk(book, `recap:${place.chapter}:${place.unit}`, place, { from: at, to: at }, chapter, language, true);
  }

  /** For as long as Bard runs. */
  const stories = new Map<string, Explaining>();
  function story(bookId: string, load: () => Promise<BookToTell>): Explaining {
    const known = stories.get(bookId);
    if (known) {
      if (get(known.step).is === 'failed' && get(known.turns).every((t) => !t.answer)) void known.again();
      return known;
    }
    /** All of it lies before this place. */
    const source = async (): Promise<Source> => {
      const book = await load();
      return { book, place: { chapter: get(book.chapters).list.length, unit: 0 }, piece: { from: 0, to: 0 }, chapter: NOTHING, language: book.language ?? '' };
    };
    let exchange: Promise<void> | null = null;
    const fromDrive = (): Promise<void> => (exchange ??= deps.hasDrive() ? send(bookId) : null) ?? Promise.resolve();
    const it = talkOf({ kind: 'story', bookId, id: 'story', sentence: '', place: { chapter: 0, unit: 0 }, source, fromDrive });
    const explaining = { ...it.explaining, length: 0 };
    stories.set(bookId, explaining);
    void it.begin();
    return explaining;
  }

  /** The one that there is, or a new one. */
  function talk(book: BookToTell, id: string, place: TextPlace, piece: Piece, chapter: ChapterText, language: string, isRecap: boolean): Explaining {
    let mine = talking.get(book);
    if (!mine) talking.set(book, (mine = new Map()));
    const known = mine.get(id);
    if (known) {
      if (get(known.step).is === 'failed' && get(known.turns).every((t) => !t.answer)) void known.again();
      return known;
    }
    const sentence = clean(chapter.text.slice(piece.from, piece.to)).trim();
    const source = async (): Promise<Source> => ({ book, place, piece, chapter, language });
    const it = talkOf({ kind: isRecap ? 'recap' : 'sentence', bookId: book.book.id, id, sentence, place, source, fromDrive: () => fromDrive(book) });
    mine.set(id, { ...it.explaining, length: isRecap ? 0 : (chapter.units[piece.to - 1] ?? place.unit) - place.unit + 1 });
    void it.begin();
    return mine.get(id)!;
  }

  function talkOf({ kind, bookId, id, sentence, place, source, fromDrive }: Asking): { explaining: Omit<Explaining, 'length'>; begin(): Promise<void> } {
    const isRecap = kind !== 'sentence';
    const turns = writable<Turn[]>([]);
    const step = writable<ExplainStep>({ is: 'reading' });
    let isBusy = false;
    let asked = get(provider);

    /** By its place; when the file has changed since, by its words. */
    const find = ({ talks }: Explained): [string, Talk] | null => {
      if (talks[id]?.sentence === sentence) return [id, talks[id]];
      if (sentence.length < OWN_SENTENCE) return null;
      return Object.entries(talks).find(([, t]) => t.sentence === sentence) ?? null;
    };
    const show = (talk: Talk | undefined): void => {
      if (talk) turns.set(talk.turns);
    };
    /** Also takes in what came from another device or tab meanwhile. */
    const keep = async (turn: Turn): Promise<void> => {
      const put = (list: Turn[]): Turn[] => (list.some((t) => t.at === turn.at) ? list.map((t) => (t.at === turn.at ? turn : t)) : [...list, turn]);
      turns.update(put);
      try {
        const all = await store.change(bookId, (all) => {
          const [key, old] = find(all) ?? [id, undefined];
          const talk: Talk = { sentence, place: old?.place ?? place, turns: put(old?.turns ?? []), changedAt: now().toISOString() };
          return { ...all, talks: { ...all.talks, [key]: talk } };
        });
        show(find(all)?.[1]);
      } catch (err) {
        console.warn('bard explain: could not keep an answer:', err); // it shows, as long as the book is open
      }
    };

    async function begin(): Promise<void> {
      isBusy = true;
      try {
        const here = await store.read(bookId).then(find, () => null);
        show(here?.[1]);
        const drive = fromDrive();
        const look = (): Promise<void> => store.read(bookId).then((all) => show(find(all)?.[1]), () => {});
        if (here?.[1].turns[0]?.answer) void drive.then(look); // more may have been asked elsewhere
        else {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([drive, new Promise<void>((done) => (timer = setTimeout(done, DRIVE_MS)))]);
          clearTimeout(timer);
          await look();
        }
      } finally {
        isBusy = false;
      }
      const [first] = get(turns);
      if (first?.answer) step.set({ is: 'rest' });
      else await answer(first ?? { question: null, answer: null, at: now().toISOString() });
    }

    async function answer(turn: Turn): Promise<void> {
      if (isBusy) return;
      isBusy = true;
      asked = get(provider);
      try {
        await keep(turn);
        await keep(await think(turn));
        step.set({ is: 'rest' });
      } catch (err) {
        if (!(err instanceof AskError || err instanceof NotOnDeviceError || err instanceof SpoilerError)) console.warn('bard explain:', err);
        step.set({ is: 'failed', who: asked, why: err instanceof AskError ? err.why : err instanceof NotOnDeviceError ? 'text' : err instanceof SpoilerError ? 'spoiler' : 'odd' });
      } finally {
        isBusy = false;
        void send(bookId);
      }
    }

    /** All that they have read. It stays the same for this sentence. */
    let met: Words | null = null;
    let from: Source | null = null;
    async function think(turn: Turn): Promise<Turn> {
      step.set({ is: 'reading' });
      if (navigator.onLine === false) throw new AskError('offline');
      const kept = parseKeys(await secret.read());
      const who = (asked = kept.use);
      if (!kept[who]) throw new AskError('key');
      const { book, place, piece, chapter: { text: chapterText, units }, language } = (from ??= await source());
      const earlier = await textOf(book).before(place.chapter);
      const base = earlier.text.length;
      const soFar: SoFar = { text: earlier.text + chapterText.slice(0, piece.to), starts: earlier.starts, numbers: [...earlier.numbers, place.chapter], units: [...earlier.units, units] };
      const pieces = stretchesOf(soFar.text, soFar.starts);
      const hasAll = await makeNotes(who, book, soFar, pieces, { onProgress: (done, of) => step.set({ is: 'notes', done, of }) });
      const { notes } = await store.read(bookId);
      const isWhole = hasAll && !pieces.some((p) => notes[keyOf(p)]?.isBlocked);
      step.set({ is: 'asking', who });

      const before = soFar.text.slice(0, base + piece.from);
      const border = before.length > MOST_BEFORE ? before.indexOf('\n', before.length - MOST_BEFORE) + 1 : 0;
      const near = border || Math.max(0, before.length - MOST_BEFORE);
      // A recap leaves out nothing: all that no note tells of yet goes along as it stands.
      const recentFrom = isRecap ? Math.min(near, pieces.at(-1)?.to ?? 0) : near;
      met ??= await wordsIn(soFar.text, language);
      const past = get(turns).filter((t) => t.answer && t.at !== turn.at);
      const words = [sentence, ...past.map((t) => t.question ?? ''), turn.question ?? ''].join('\n');
      const scenes = isRecap && turn.question === null ? [] : scenesFor({ text: soFar.text, until: recentFrom, words: met, asked: words, near: before.slice(Math.max(recentFrom, before.length - NEAR)), budget: MOST_SCENES });
      const material: Material = {
        notes: fitNotes(pieces.flatMap((p) => (notes[keyOf(p)] ? [{ where: labelOf(book, soFar, p), note: notes[keyOf(p)]! }] : []))),
        scenes: scenes.map((s) => ({ where: labelOf(book, soFar, s), text: clean(soFar.text.slice(s.from, s.to)).trim() })),
        before: clean(before.slice(recentFrom)),
        sentence: isRecap ? null : sentence,
        ...(kind === 'story' ? { isWhole: true } : {}),
        isHeard: book.isHeard,
      };

      let without: string[] = [];
      for (let tries = 0; ; tries++) {
        const { answer, model } = await askers[who].ask(questionFor(material, past, turn.question, without), (waits) => step.set({ is: waits ? 'waiting' : 'asking', who }));
        const names = await laterNames(wholeText(answer), [turn.question ?? '', ...past.flatMap((t) => [t.question ?? '', wholeText(t.answer!)])], met);
        // Of a book that they know to its end, a strange name may be of a later one, or just a word: once more is enough.
        if (!names.length || (kind === 'story' && tries > 0)) return { ...turn, answer, model, ...(isWhole ? {} : { isThin: true }) };
        if (tries > 0) throw new SpoilerError();
        without = names;
      }
    }

    /** Names of the rest of the book. The model can know it from elsewhere, whatever it is told. */
    let rest: Promise<Words> | null = null;
    /** `said`: what they have asked, and been answered, already. */
    async function laterNames(answer: string, said: string[], met: Words): Promise<string[]> {
      const asked = new Words(said.join('\n'));
      const strange = unmet(answer, met).filter((w) => !asked.has(w) && !(from!.book.isHeard && met.hasLike(w)));
      if (!strange.length) return [];
      const { book, place, piece, chapter, language } = from!;
      if (kind === 'story') {
        const own = new Words(answer, language);
        return strange.filter((w) => own.isName(w));
      }
      const later = await (rest ??= textOf(book).after(place.chapter).then((text) => wordsIn(`${chapter.text.slice(piece.to)}\n${text}`, language)));
      return strange.filter((w) => later.isName(w));
    }

    return {
      explaining: {
        sentence,
        place,
        turns: readonly(turns),
        step: readonly(step),
        async ask(question) {
          const words = question.replace(/\s+/g, ' ').trim().slice(0, 500);
          if (words) await answer({ question: words, answer: null, at: now().toISOString() });
        },
        async again(at) {
          const open = get(turns).filter((t) => !t.answer && (at === undefined || t.at === at)).at(-1);
          await answer(open ?? { question: null, answer: null, at: now().toISOString() });
        },
      },
      begin,
    };
  }

  return {
    hasKey,
    keys: derived(keys, (k) => ({ gemini: !!k.gemini, claude: !!k.claude })),
    provider,
    async load() {
      keys.set(parseKeys(await secret.read().catch(() => null)));
    },
    async setKey(who, key) {
      const whose = looksLike(key);
      if (whose && whose !== who) throw new AskError('key');
      const mine = signOuts;
      await askers[who].check(key);
      await changeKeys((k) => (mine === signOuts ? { ...k, [who]: key, use: who } : k)); // signed out meanwhile: they are gone
      if (who === 'gemini') await local.del(USED_UP).catch(() => {}); // that was the other key
    },
    use: (who) => changeKeys((k) => (k[who] ? { ...k, use: who } : k)),
    keyText: (who) => keyOfTheirs(who)(),
    forgetKey: (who) => changeKeys(({ [who]: _, ...k }) => k),
    forgetKeys() {
      signOuts++;
      const run = changing.then(async () => {
        await secret.write(null); // whatever is there, also when it can't be read
        keys.set(NO_KEYS);
      });
      changing = run.catch(() => {});
      return run;
    },
    open,
    recap,
    story,
    readTo(book, place) {
      if (!get(hasKey) || readAt.get(book) === place.chapter) return;
      readAt.set(book, place.chapter);
      void fromDrive(book);
      void noteFinished(book, place.chapter).catch(() => {}); // the next question makes it
    },
  };
}

async function wordsIn(text: string, language: string): Promise<Words> {
  const words = new Words('', language);
  for (let from = 0; from < text.length; ) {
    const border = text.indexOf('\n', from + AT_ONCE);
    const to = border < 0 ? text.length : border + 1;
    if (from) await idle();
    words.add(text.slice(from, to));
    from = to;
  }
  return words;
}

class SpoilerError extends Error {}
