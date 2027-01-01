/**
 * The words of the book in the player, for the lock screen: the page is asleep there, so the native part gets all of
 * them, once for each book. `lines/Lines.kt` reads them.
 */
import { get } from 'svelte/store';
import { UnreadableError } from '../../app/reading';
import { partsKeyOf } from '../../core/library/index';
import type { Sentence } from '../../core/reading/narration';
import { isEbook } from '../../core/types';
import { controllerState, type AppContext } from '../../ui/stores/app';
import { lockLines } from '../../ui/stores/playerPrefs';
import type { BardPlugin } from './bridge';

/** After trouble, such as no connection. */
const AGAIN_MS = 30_000;

export interface LinesToPack {
  book: string;
  /** Which version of the words this is. */
  key: string;
  /** Its files, in their order. `toMs`: how far somebody has listened, null for all of it. */
  files: Array<{ id: string; toMs: number | null }>;
  /** In the order they are spoken. */
  sentences: Sentence[];
  words: string[];
}

export function packLines({ book, key, files, sentences, words }: LinesToPack): string {
  const all = files.map((f) => ({ ...f, begin: [] as number[], end: [] as number[], text: [] as string[] }));
  sentences.forEach((s, i) => {
    const file = all[s.file];
    if (!file || !words[i]) return;
    file.begin.push(Math.round(s.beginMs));
    file.end.push(Math.round(s.endMs));
    file.text.push(words[i]);
  });
  return JSON.stringify({ v: 1, book, key, files: all });
}

type Ctx = Pick<AppContext, 'books' | 'reading'> & Partial<Pick<AppContext, 'spoken'>>;

/** As long as the listener wants them. Returns the way to stop. */
export function tellLockLines(ctx: Ctx, native: Pick<BardPlugin, 'hasLines' | 'putLines'>): () => void {
  let stopped = false;
  let bookId: string | null = null;
  /** Of the words that are there, or that can't be had. */
  let done = '';
  let working = false;
  let changed = false;
  let again: ReturnType<typeof setTimeout> | undefined;

  /** What to bring, and how. Null: this book has no words, or not yet. */
  function wanted(id: string): { key: string; make(): Promise<LinesToPack> } | null {
    const book = ctx.books.rawBook(id);
    if (!book) return null;
    const count = (n: { sentence(i: number): Sentence | null; count: number }): Sentence[] => Array.from({ length: n.count }, (_, i) => n.sentence(i)!);
    if (isEbook(book)) {
      // The voice can be an audiobook it is paired with, and another one later.
      const voice = ctx.books.voiceOf(id);
      const key = voice === undefined ? partsKeyOf(book) : `${partsKeyOf(book)} ${ctx.books.soundKey(voice)}`;
      return {
        key,
        async make() {
          const narration = await ctx.reading.narrationOf(id);
          const words = await ctx.reading.allWords(id);
          return { book: id, key, files: narration.parts.parts.map((p) => ({ id: p.fileId, toMs: null })), sentences: count(narration), words };
        },
      };
    }
    const written = ctx.spoken && get(ctx.spoken.now);
    if (written?.bookId !== id) return null;
    const { text, whole, mended } = written;
    const key = JSON.stringify([partsKeyOf(book), text.count, whole, mended]);
    return {
      key,
      async make() {
        const sentences = count(text);
        return { book: id, key, files: book.parts.map((p, i) => ({ id: p.fileId, toMs: text.heardTo(i) })), sentences, words: text.wordsOf(sentences) };
      },
    };
  }

  async function bring(id: string): Promise<void> {
    const it = wanted(id);
    const name = it && `${id} ${it.key}`;
    if (!it || name === done) return;
    try {
      if (!(await native.hasLines({ bookId: id, key: it.key })).has) {
        const lines = packLines(await it.make());
        if (id !== bookId || stopped) return;
        await native.putLines({ lines });
      }
      done = name!;
    } catch (err) {
      if (err instanceof UnreadableError && err.why !== 'offline') done = name!; // it stays so
      else again = setTimeout(look, AGAIN_MS);
    }
  }

  async function look(): Promise<void> {
    changed = true;
    if (working) return;
    working = true;
    while (changed && !stopped) {
      changed = false;
      clearTimeout(again);
      if (bookId !== null && get(lockLines)) await bring(bookId);
    }
    working = false;
  }

  const stops = [
    controllerState.subscribe((st) => {
      if ((st?.bookId ?? null) === bookId) return;
      bookId = st?.bookId ?? null;
      void look();
    }),
    lockLines.subscribe(() => void look()),
    ctx.spoken?.now.subscribe(() => void look()),
  ];
  return () => {
    stopped = true;
    clearTimeout(again);
    for (const stop of stops) stop?.();
  };
}
