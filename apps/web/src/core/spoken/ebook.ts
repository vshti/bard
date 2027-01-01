/** An ebook that helps to write down its audiobook: its text, and the names in it. It is read here and sent nowhere. */
import { readContents, readPackage, textPaths } from '../epub/package';
import { BadZipError, openZip } from '../epub/zip';
import type { RangeReader } from '../media/rangeReader';
import { bodyOf, idle, plainText } from '../reading/bookText';
import type { EbookContents } from './headings';

/** `protected`: with a copy protection. `damaged`: no EPUB, or one without text. `other`: of another book. */
export type EbookTrouble = 'protected' | 'damaged' | 'other';
export class EbookError extends Error {
  override name = 'EbookError';
  constructor(readonly why: EbookTrouble) {
    super(why);
  }
}

const readerOf = (file: Blob): RangeReader => ({
  size: file.size,
  read: async (at, length) => new Uint8Array(await file.slice(at, at + length).arrayBuffer()),
});
/** A book has more. */
const LEAST_WORDS = 200;

/** All of its text, in the order in which it is read, and where its contents lead to. Rejects with an `EbookError`. */
export async function readEbook(file: Blob): Promise<EbookContents> {
  const texts: string[] = [];
  const chapters: EbookContents['chapters'] = [];
  let length = 0;
  try {
    const zip = await openZip(readerOf(file));
    if ((await readPackage(zip)).protected) throw new EbookError('protected');
    const contents = await readContents(zip).catch(() => []);
    for (const path of await textPaths(zip)) {
      await idle();
      // One that is damaged may be missing.
      const bytes = await zip.read(path).catch(() => null);
      if (!bytes) continue;
      const ids = new Map<string, number>();
      const { text } = plainText(bodyOf(new TextDecoder().decode(bytes), path), (el, at) => el.id && !ids.has(el.id) && ids.set(el.id, at));
      for (const c of contents) if (c.path === path) chapters.push({ title: c.title, at: length + (ids.get(c.id) ?? 0) });
      texts.push(text);
      length += text.length + 1;
    }
  } catch (err) {
    if (err instanceof BadZipError) throw new EbookError('damaged');
    throw err;
  }
  const text = texts.join('\n');
  if (text.split(/\s+/, LEAST_WORDS).length < LEAST_WORDS) throw new EbookError('damaged');
  return { text, chapters };
}

/** The model weighs each of them at every word: more would do more harm than good. */
export const MOST_NAMES = 100;
const LEAST_TIMES = 3;

/**
 * The names and the invented words of a book, those that come most often first: with a capital where no sentence begins, and
 * hardly ever without.
 */
export function namesIn(text: string, most = MOST_NAMES): string[] {
  const names = new Map<string, number>();
  const small = new Map<string, number>();
  const count = (map: Map<string, number>, word: string): void => void map.set(word, (map.get(word) ?? 0) + 1);
  for (const [word] of text.matchAll(/(?<![\p{L}\p{M}'’])\p{Ll}[\p{L}\p{M}]+/gu)) count(small, word);
  for (const [word] of text.matchAll(/(?<=[\p{Ll},;:] )\p{Lu}[\p{L}\p{M}]*\p{Ll}[\p{L}\p{M}]*/gu)) if (word.length > 2) count(names, word);
  return [...names]
    .filter(([word, n]) => n >= LEAST_TIMES && (small.get(word.toLowerCase()) ?? 0) < n / 4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, most)
    .map(([word]) => word);
}

const plainTitle = (title: string): string =>
  title
    .normalize('NFD')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .toLowerCase()
    .replace(/\p{M}|['’]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/^(the|an?) /, ' ')
    .trim();
/** Of the same book, as far as their names say. */
export const isSameTitle = (a: string, b: string): boolean => plainTitle(a) !== '' && plainTitle(a) === plainTitle(b);
