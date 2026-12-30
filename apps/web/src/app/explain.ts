/**
 * Plan 8: explains a sentence of an ebook from what stands before it, with the reader's own Gemini key. Nothing is
 * asked without a key. Nothing after the sentence is sent, and no note of a part that isn't read to its end.
 */
import { get, readonly, writable, type Readable } from 'svelte/store';
import { createGemini, FLASH, FLASH_LITE, GeminiError, type GeminiWhy, type Model } from '../core/explain/gemini';
import { fitNotes, MOST_BEFORE, MOST_SCENES, notesFor, questionFor, wholeText, type Material } from '../core/explain/prompts';
import type { Explained, Talk, Turn } from '../core/explain/records';
import { scenesFor } from '../core/explain/scenes';
import { ExplainStore } from '../core/explain/store';
import { sentenceIn, stretchesOf, unmet, Words, type Piece } from '../core/explain/text';
import { chapterBody, plainText } from '../core/reading/bookText';
import { NotOnDeviceError } from '../core/reading/ebookFiles';
import type { TextPlace } from '../core/reading/units';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { KeyValueStore, SecretStore } from '../platform/types';
import { runPool } from './pool';
import type { OpenedBook } from './reading';

export type { Talk, Turn } from '../core/explain/records';
export { FLASH_LITE, GeminiError };

/** `text`: the book's own isn't here. `spoiler`: the answer had something that the reader hasn't met. */
export type ExplainWhy = GeminiWhy | 'text' | 'spoiler';
export type ExplainStep =
  | { is: 'rest' }
  | { is: 'reading' }
  /** Going through what isn't in the notes yet. */
  | { is: 'notes'; done: number; of: number }
  | { is: 'asking' }
  /** Google wants a moment between two questions. */
  | { is: 'waiting' }
  | { is: 'failed'; why: ExplainWhy };

/** One sentence, and what was asked about it. */
export interface Explaining {
  sentence: string;
  place: TextPlace;
  /** How far the sentence goes, in units. */
  length: number;
  turns: Readable<Turn[]>;
  step: Readable<ExplainStep>;
  /** Never rejects: `step` tells. It goes on when nobody looks any more. */
  ask(question: string): Promise<void>;
  /** The question that has no answer yet, once more. */
  again(): Promise<void>;
}

export interface Explain {
  hasKey: Readable<boolean>;
  /** Reads whether there is a key. Never rejects. */
  load(): Promise<void>;
  /** Asks Google whether it is one, then keeps it on this device. Rejects with `GeminiError`, or when it can't be kept. */
  setKey(key: string): Promise<void>;
  forgetKey(): Promise<void>;
  /** The sentence at this place. What is known of it shows at once; else Gemini is asked. Rejects when the text isn't here. */
  open(book: OpenedBook, place: TextPlace, language: string): Promise<Explaining>;
  /** The reader has turned to this place: a chapter that is finished gets its note. */
  readTo(book: OpenedBook, place: TextPlace): void;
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
const BATCH = 200_000;
const BATCHES_AT_ONCE = 3;
/** More missing than this waits for the first question: somebody may only be looking around in the book. */
const MOST_UNASKED = 2;
const NEAR = 1_500;
/** Before the first of the contents. */
const BEGINNING = 'Beginning';
/** Shorter ones come more than once in a book. */
const OWN_SENTENCE = 40;

/** Without the places where a word may break, and without the number of a footnote behind a word ("bell1"). */
const clean = (text: string): string => text.replaceAll('\u00ad', '').replace(/(\p{Ll}{3}[.,;:!?”’"]*)\d{1,3}(?![\p{L}\d])/gu, '$1');

/** The chapters of a book as text, each read once. */
class BookText {
  private readonly chapters = new Map<number, Promise<{ text: string; units: number[] }>>();
  constructor(private readonly book: OpenedBook) {}

  chapter(i: number): Promise<{ text: string; units: number[] }> {
    let known = this.chapters.get(i);
    if (!known) {
      const path = get(this.book.chapters).list[i]!.path;
      known = chapterBody(this.book.files, path).then(plainText, (err: unknown) => {
        if (err instanceof NotOnDeviceError) throw err;
        return { text: '', units: [] }; // damaged, as it is for the page
      });
      this.chapters.set(i, known);
      known.catch(() => this.chapters.delete(i));
    }
    return known;
  }

  /** The chapters before this one, one after another. `starts`: where each begins, and where the text ends. */
  async before(chapter: number): Promise<{ text: string; starts: number[]; numbers: number[] }> {
    const { list } = get(this.book.chapters);
    const starts: number[] = [];
    const numbers: number[] = [];
    const texts: string[] = [];
    let length = 0;
    for (let i = 0; i < chapter; i++) {
      if (!list[i]!.units) continue; // notes and the like, outside the reading order
      const { text } = await this.chapter(i);
      starts.push(length);
      numbers.push(i);
      texts.push(text, '\n');
      length += text.length + 1;
    }
    return { text: texts.join(''), starts: [...starts, length], numbers };
  }

  /** What comes after this chapter, as far as it can be had. */
  async after(chapter: number): Promise<string> {
    const { list } = get(this.book.chapters);
    const texts: string[] = [];
    for (let i = chapter + 1; i < list.length; i++) texts.push((await this.chapter(i).catch(() => ({ text: '' }))).text);
    return texts.join('\n');
  }
}

export function createExplain(deps: ExplainDeps): Explain {
  const { secret, local, now } = deps;
  const hasKey = writable(false);
  const store = new ExplainStore(deps);
  const gemini = createGemini({
    fetchFn: deps.fetchFn,
    key: () => secret.read(),
    usedUp: {
      get: async () => (await local.get<Partial<Record<Model, number>>>(USED_UP).catch(() => undefined)) ?? {},
      set: (until) => local.set(USED_UP, until),
    },
    now: () => now().getTime(),
    sleep: deps.sleep,
  });
  const texts = new WeakMap<OpenedBook, BookText>();
  const textOf = (book: OpenedBook): BookText => {
    let text = texts.get(book);
    if (!text) texts.set(book, (text = new BookText(book)));
    return text;
  };
  const whereIs = (book: OpenedBook, chapter: number): string => {
    const item = get(book.toc).filter((t) => t.place.chapter <= chapter).at(-1);
    return item?.title ?? BEGINNING;
  };
  const send = (bookId: string): void => {
    if (deps.hasDrive()) void store.sync(bookId).catch((err: unknown) => console.warn('bard explain: could not exchange with Drive:', err));
  };

  // ---- notes on the story so far

  /** One at a time per book: a question waits for the note that is being made, and doesn't make it again. */
  const making = new Map<string, Promise<unknown>>();
  interface SoFar {
    text: string;
    starts: number[];
    numbers: number[];
  }
  const labelOf = (book: OpenedBook, { starts, numbers }: SoFar, { from, to }: Piece): string => {
    const at = (offset: number): number => numbers[numbers.filter((_, i) => starts[i]! <= offset).length - 1] ?? 0;
    const [first, last] = [whereIs(book, at(from)), whereIs(book, at(to - 1))];
    return first === last || first === BEGINNING ? last : `${first} to ${last}`; // a title page is no place of its own
  };
  const keyOf = ({ from, to }: Piece): string => `${from}-${to}`;

  /** Resolves with whether all are there now. Rejects when asking is of no use: no key, no connection. */
  function makeNotes(book: OpenedBook, soFar: SoFar, pieces: Piece[], { most = Infinity, onProgress }: { most?: number; onProgress?(done: number, of: number): void } = {}): Promise<boolean> {
    const bookId = book.book.id;
    const run = (making.get(bookId) ?? Promise.resolve()).then(async () => {
      const { notes } = await store.read(bookId);
      const missing = pieces.filter((p) => !notes[keyOf(p)]);
      if (!missing.length) return true;
      if (missing.length > most) return false;
      const batches: Piece[][] = [];
      let room = 0;
      for (const piece of missing) {
        const length = piece.to - piece.from;
        if (length > room || !batches.length) {
          batches.push([]);
          room = BATCH;
        }
        batches.at(-1)!.push(piece);
        room -= length;
      }
      let done = 0;
      let failed = 0;
      let useless: GeminiError | null = null;
      onProgress?.(done, batches.length);
      await runPool(batches, BATCHES_AT_ONCE, async (batch) => {
        if (useless) return;
        try {
          failed += await noteBatch(book, soFar, batch);
        } catch (err) {
          if (!(err instanceof GeminiError)) throw err;
          failed += batch.length;
          if (['key', 'offline', 'place', 'used-up'].includes(err.why)) useless = err;
        }
        onProgress?.(++done, batches.length);
      });
      send(bookId);
      // The question can still be asked: of the larger model, and from the scenes alone.
      if (useless && (useless as GeminiError).why !== 'used-up') throw useless;
      return failed === 0;
    });
    making.set(bookId, run.catch(() => {}));
    return run;
  }

  /** Resolves with how many are missing still. */
  async function noteBatch(book: OpenedBook, soFar: SoFar, batch: Piece[]): Promise<number> {
    const told = batch.map((p) => ({ where: labelOf(book, soFar, p), text: clean(soFar.text.slice(p.from, p.to)) }));
    try {
      const { answer } = await gemini.ask({ models: [FLASH_LITE], ...notesFor(told), patienceMs: 65_000 });
      await store.change(book.book.id, (all) => ({ ...all, notes: { ...all.notes, ...Object.fromEntries([...answer].map(([i, note]) => [keyOf(batch[i]!), note])) } }));
      return batch.length - answer.size;
    } catch (err) {
      if (!(err instanceof GeminiError) || err.why !== 'blocked') throw err;
      if (batch.length > 1) {
        const half = Math.ceil(batch.length / 2);
        return (await noteBatch(book, soFar, batch.slice(0, half))) + (await noteBatch(book, soFar, batch.slice(half)));
      }
      // Google won't have this part: it isn't asked for again and again.
      await store.change(book.book.id, (all) => ({ ...all, notes: { ...all.notes, [keyOf(batch[0]!)]: { full: '', brief: '' } } }));
      return 0;
    }
  }

  const readAt = new WeakMap<OpenedBook, number>();
  async function noteFinished(book: OpenedBook, chapter: number): Promise<void> {
    if (!get(hasKey) || navigator.onLine === false || !get(book.chapters).list[chapter]?.units) return;
    const soFar = await textOf(book).before(chapter);
    await makeNotes(book, soFar, stretchesOf(soFar.text, soFar.starts), { most: MOST_UNASKED });
  }

  // ---- a sentence

  const talking = new WeakMap<OpenedBook, Map<string, Explaining>>();
  const synced = new WeakSet<OpenedBook>();

  async function open(book: OpenedBook, place: TextPlace, language: string): Promise<Explaining> {
    const { text, units } = await textOf(book).chapter(place.chapter);
    const at = Math.max(0, units.findIndex((u) => u >= place.unit));
    const piece = sentenceIn(text, at, language);
    const start = units[piece.from] ?? place.unit;
    const id = `${place.chapter}:${start}`;
    let mine = talking.get(book);
    if (!mine) talking.set(book, (mine = new Map()));
    const known = mine.get(id);
    if (known) {
      if (get(known.step).is === 'failed' && get(known.turns).every((t) => !t.answer)) void known.again();
      return known;
    }
    const it = talkOf(book, id, { chapter: place.chapter, unit: start }, piece, text);
    mine.set(id, { ...it.explaining, length: (units[piece.to - 1] ?? start) - start + 1 });
    void it.begin();
    return mine.get(id)!;
  }

  function talkOf(book: OpenedBook, id: string, place: TextPlace, piece: Piece, chapterText: string): { explaining: Omit<Explaining, 'length'>; begin(): Promise<void> } {
    const bookId = book.book.id;
    const sentence = clean(chapterText.slice(piece.from, piece.to)).trim();
    const turns = writable<Turn[]>([]);
    const step = writable<ExplainStep>({ is: 'reading' });
    let isBusy = false;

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
        if (!here?.[1].turns[0]?.answer && deps.hasDrive() && !synced.has(book)) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const isIn = await Promise.race([store.sync(bookId).then(() => true, () => false), new Promise<boolean>((done) => (timer = setTimeout(() => done(false), DRIVE_MS)))]);
          clearTimeout(timer);
          if (isIn) synced.add(book);
          show((await store.read(bookId).then(find, () => null))?.[1]);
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
      try {
        await keep(turn);
        await keep(await think(turn));
        step.set({ is: 'rest' });
      } catch (err) {
        if (!(err instanceof GeminiError || err instanceof NotOnDeviceError || err instanceof SpoilerError)) console.warn('bard explain:', err);
        step.set({ is: 'failed', why: err instanceof GeminiError ? err.why : err instanceof NotOnDeviceError ? 'text' : err instanceof SpoilerError ? 'spoiler' : 'odd' });
      } finally {
        isBusy = false;
        send(bookId);
      }
    }

    async function think(turn: Turn): Promise<Turn> {
      step.set({ is: 'reading' });
      if (navigator.onLine === false) throw new GeminiError('offline');
      if (!(await secret.read())) throw new GeminiError('key');
      const earlier = await textOf(book).before(place.chapter);
      const base = earlier.text.length;
      const soFar: SoFar = { text: earlier.text + chapterText.slice(0, piece.to), starts: earlier.starts, numbers: [...earlier.numbers, place.chapter] };
      const pieces = stretchesOf(soFar.text, soFar.starts);
      const isWhole = await makeNotes(book, soFar, pieces, { onProgress: (done, of) => step.set({ is: 'notes', done, of }) });
      const { notes } = await store.read(bookId);
      step.set({ is: 'asking' });

      const from = base + piece.from;
      const before = soFar.text.slice(0, from);
      const border = before.length > MOST_BEFORE ? before.indexOf('\n', before.length - MOST_BEFORE) + 1 : 0;
      const recentFrom = border || Math.max(0, before.length - MOST_BEFORE);
      const met = new Words(soFar.text);
      const past = get(turns).filter((t) => t.answer && t.at !== turn.at);
      const asked = [sentence, ...past.map((t) => t.question ?? ''), turn.question ?? ''].join('\n');
      const scenes = scenesFor({ text: soFar.text, until: recentFrom, words: met, asked, near: before.slice(Math.max(recentFrom, before.length - NEAR)), budget: MOST_SCENES });
      const material: Material = {
        notes: fitNotes(pieces.flatMap((p) => (notes[keyOf(p)] ? [{ where: labelOf(book, soFar, p), note: notes[keyOf(p)]! }] : []))),
        scenes: scenes.map((s) => ({ where: labelOf(book, soFar, s), text: clean(soFar.text.slice(s.from, s.to)).trim() })),
        before: clean(before.slice(recentFrom)),
        sentence,
      };

      let without: string[] = [];
      for (let tries = 0; ; tries++) {
        const { answer, model } = await gemini.ask({ models: [FLASH, FLASH_LITE], ...questionFor(material, past, turn.question, without) }, (waits) => step.set({ is: waits ? 'waiting' : 'asking' }));
        const names = await laterNames(wholeText(answer), turn.question, met);
        if (!names.length) return { ...turn, answer, model, ...(isWhole ? {} : { isThin: true }) };
        if (tries > 0) throw new SpoilerError();
        without = names;
      }
    }

    /** Names of the rest of the book. The model can know it from elsewhere, whatever it is told. */
    let rest: Promise<Words> | null = null;
    async function laterNames(answer: string, question: string | null, met: Words): Promise<string[]> {
      const asked = new Words(question ?? '');
      const strange = unmet(answer, met).filter((w) => !asked.has(w));
      if (!strange.length) return [];
      const later = await (rest ??= textOf(book).after(place.chapter).then((text) => new Words(`${chapterText.slice(piece.to)}\n${text}`)));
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
        async again() {
          const open = get(turns).find((t) => !t.answer);
          await answer(open ?? { question: null, answer: null, at: now().toISOString() });
        },
      },
      begin,
    };
  }

  return {
    hasKey: readonly(hasKey),
    async load() {
      hasKey.set(!!(await secret.read().catch(() => null)));
    },
    async setKey(key) {
      await gemini.check(key);
      await secret.write(key);
      await local.del(USED_UP).catch(() => {}); // that was the other key
      hasKey.set(true);
    },
    async forgetKey() {
      await secret.write(null);
      hasKey.set(false);
    },
    open,
    readTo(book, place) {
      if (!get(hasKey) || readAt.get(book) === place.chapter) return;
      readAt.set(book, place.chapter);
      void noteFinished(book, place.chapter).catch(() => {}); // the next question makes it
    },
  };
}

class SpoilerError extends Error {}
