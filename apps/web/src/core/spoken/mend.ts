/**
 * Puts the ebook's own words where the audiobook says the same. What was added, left out or said in another way stays as it
 * was heard: a dramatized book is not its ebook word for word.
 */

import type { Line } from './record';

/** Words as they stand in the book, in its order: with capitals, and with the marks around them. */
export interface BookWords {
  words: string[];
  /** The same as they are compared. */
  bare: string[];
  /** Where a row of words stands, if it stands there only once. */
  places: Map<string, number>;
  known: Set<string>;
  /** Those that stand there without a capital. */
  small: Set<string>;
}

/** So many words in a row tell a place in a book. */
const ROW = 5;
/** Between two places that are sure, no more words are compared one by one. */
const MOST_BETWEEN = 600;
/** What may be one and the same said and misheard. */
const MOST_MISHEARD = 5;
/** 0: nothing alike, 1: the same. */
const ALIKE = 0.6;

/** A dash between two words is where one ends. */
export const wordsIn = (text: string): string[] => text.replace(/([—–]+|\.\.\.|…)(?=[\p{L}\p{N}])/gu, '$1 ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
export const bareOf = (word: string): string => word.toLowerCase().normalize('NFD').replace(/[^\p{L}\p{N}]/gu, '');
/** The words as they are compared, each of them one of `bookWords`. */
export const bareWords = (text: string): string[] => wordsIn(text).map(bareOf);

export const bookWords = (text: string): BookWords => asBook(wordsIn(text));

export function asBook(words: string[]): BookWords {
  const bare = words.map(bareOf);
  const places = new Map<string, number>();
  for (let i = 0; i + ROW <= bare.length; i++) {
    const row = bare.slice(i, i + ROW).join(' ');
    places.set(row, places.has(row) ? -1 : i);
  }
  return { words, bare, places, known: new Set(bare), small: new Set(bare.filter((_, i) => !CAPITAL.test(words[i]!))) };
}

const CAPITAL = /^[^\p{L}]*\p{Lu}/u;
/** I, I'm, I'd. */
const SELF = /^[^\p{L}]*I(?![\p{L}])/u;
/** With a capital wherever it stands. */
const isName = (word: string, bare: string, { small }: BookWords): boolean => CAPITAL.test(word) && !SELF.test(word) && !small.has(bare);

/** The same word with another ending: shielded, shielding. */
const ENDING = /(ed|ing|e?s|er|ly|en)?$/;
const isForm = (a: string, b: string): boolean => a.length > 4 && a.replace(ENDING, '') === b.replace(ENDING, '');

/** Letters that sound alike become one. */
const soundOf = (word: string): string =>
  word
    .replace(/ph/g, 'f')
    .replace(/[sc]h/g, 's')
    .replace(/ck|[cqx]/g, 'k')
    .replace(/z/g, 's')
    .replace(/[jy]/g, 'i')
    .replace(/w/g, 'v')
    .replace(/h/g, '')
    .replace(/(.)\1+/g, '$1');
const VOWEL = /[aeiou]/;

/** How much two words, or a few without the spaces, sound the same. */
export function alike(a: string, b: string): number {
  const [x, y] = [soundOf(a), soundOf(b)];
  if (x === y) return 1;
  if (!x || !y) return 0;
  let row = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) {
      const [p, q] = [x[i - 1]!, y[j - 1]!];
      const other = p === q ? 0 : VOWEL.test(p) && VOWEL.test(q) ? 0.4 : 1;
      next.push(Math.min(row[j - 1]! + other, row[j]! + (VOWEL.test(p) ? 0.6 : 1), next[j - 1]! + (VOWEL.test(q) ? 0.6 : 1)));
    }
    row = next;
  }
  return 1 - row[y.length]! / Math.max(x.length, y.length);
}

/** Of pairs in the order of `i`, the most whose `j` grows too. */
function rising(pairs: Array<[i: number, j: number]>): Array<[i: number, j: number]> {
  const ends: number[] = [];
  const before: number[] = [];
  pairs.forEach(([, j], k) => {
    let [lo, hi] = [0, ends.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[ends[mid]!]![1] < j) lo = mid + 1;
      else hi = mid;
    }
    before[k] = lo ? ends[lo - 1]! : -1;
    ends[lo] = k;
  });
  const out: Array<[number, number]> = [];
  for (let k = ends.at(-1) ?? -1; k >= 0; k = before[k]!) out.push(pairs[k]!);
  return out.reverse();
}

/** The equal words between two places, as many as there can be in order. */
function between(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number, into: Int32Array): void {
  const [n, m] = [a1 - a0, b1 - b0];
  if (!n || !m || n > MOST_BETWEEN || m > MOST_BETWEEN) return;
  const wide = m + 1;
  const best = new Uint16Array((n + 1) * wide);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const at = i * wide + j;
      best[at] = a[a0 + i] === b[b0 + j] ? best[at + wide + 1]! + 1 : Math.max(best[at + wide]!, best[at + 1]!);
    }
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[a0 + i] === b[b0 + j]) into[a0 + i++] = b0 + j++;
    else if (best[(i + 1) * wide + j]! >= best[i * wide + j + 1]!) i++;
    else j++;
  }
}

/** For each word that was heard, the place of the same one in the book, or -1. */
export function matched(heard: string[], { bare, places }: BookWords): Int32Array {
  const at = new Int32Array(heard.length).fill(-1);
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i + ROW <= heard.length; i++) {
    const j = places.get(heard.slice(i, i + ROW).join(' ')) ?? -1;
    if (j >= 0) pairs.push([i, j]);
  }
  for (const [i, j] of rising(pairs)) for (let k = 0; k < ROW; k++) at[i + k] = j + k;
  // Now from both ends of each, and what lies between them.
  let [lastI, lastJ] = [-1, -1];
  for (let i = 0; i <= heard.length; i++) {
    if (i < heard.length && at[i]! < 0) continue;
    const isEnd = i === heard.length;
    const isStart = lastI < 0;
    if (isStart && isEnd) return at;
    let [i0, i1] = [lastI + 1, i];
    let j0 = lastJ + 1;
    let j1 = isEnd ? Math.min(bare.length, j0 + (i1 - i0) * 2) : at[i]!;
    if (isStart) j0 = Math.max(0, j1 - (i1 - i0) * 2);
    while (!isStart && i0 < i1 && j0 < j1 && heard[i0] === bare[j0]) at[i0++] = j0++;
    while (!isEnd && i1 > i0 && j1 > j0 && heard[i1 - 1] === bare[j1 - 1]) at[--i1] = --j1;
    between(heard, bare, i0, i1, j0, j1, at);
    [lastI, lastJ] = [i, isEnd ? lastJ : at[i]!];
  }
  return at;
}

export interface Mended {
  /** As many as there were. */
  lines: string[];
  /** So many of the words that were heard are in the book too, 0 to 1. */
  fits: number;
}

/** The lines again, with the book's words. */
export function mend(lines: string[], book: BookWords): Mended {
  const heard: string[] = [];
  const bare: string[] = [];
  const lineOf: number[] = [];
  lines.forEach((line, l) =>
    wordsIn(line).forEach((word) => {
      heard.push(word);
      bare.push(bareOf(word));
      lineOf.push(l);
    }),
  );
  const at = matched(bare, book);
  /** The words of a line: each takes the place of one that was heard, or of more. */
  // One small word alone can stand in both by chance.
  const isIn = (i: number): boolean => at[i]! >= 0 && ((i > 0 && at[i - 1] === at[i]! - 1) || (i + 1 < at.length && at[i + 1] === at[i]! + 1));
  const said: Array<string[] | null> = heard.map((word, i) => [isIn(i) ? book.words[at[i]!]! : word]);
  for (let i = 0; i < heard.length; ) {
    if (at[i]! >= 0) {
      i++;
      continue;
    }
    let end = i;
    while (end < heard.length && at[end]! < 0) end++;
    const [from, to] = [i ? at[i - 1]! + 1 : -1, end < heard.length ? at[end]! : -1];
    const [n, m] = [end - i, to - from];
    if (from >= 0 && to >= 0 && m > 0 && n <= MOST_MISHEARD && m <= MOST_MISHEARD) {
      /**
       * Names, and what is no word of the book at all, were misheard. Ordinary words that differ were most likely said:
       * "I want" where the book has "she wanted".
       */
      const isMisheard = (i0: number, i1: number, j0: number, j1: number): boolean => {
        const [mine, its] = [bare.slice(i0, i1).join(''), book.bare.slice(j0, j1).join('')];
        const how = alike(mine, its);
        if (how === 1) return true;
        const hasName = book.bare.slice(j0, j1).some((w, k) => isName(book.words[j0 + k]!, w, book));
        return how >= ALIKE && (hasName || (!isForm(mine, its) && bare.slice(i0, i1).some((w) => !book.known.has(w))));
      };
      const all = (): void => {
        for (let k = 0; k < n; k++) said[i + k] = k < m ? book.words.slice(from + k, k === n - 1 ? to : from + k + 1) : null;
      };
      // Word for word where there are as many, and all of them as one where a name begins or ends elsewhere: "and alinar" for "in Dalinar".
      if (n !== m) {
        if (isMisheard(i, end, from, to)) all();
      } else {
        const good = Array.from({ length: n }, (_, k) => isMisheard(i + k, i + k + 1, from + k, from + k + 1));
        const isMissed = good.some((is, k) => !is && isName(book.words[from + k]!, book.bare[from + k]!, book));
        if (isMissed && isMisheard(i, end, from, to)) all();
        else good.forEach((is, k) => is && (said[i + k] = [book.words[from + k]!]));
      }
    }
    i = end;
  }
  const out: string[][] = lines.map(() => []);
  said.forEach((words, i) => words && out[lineOf[i]!]!.push(...words));
  const count = at.reduce((sum, j) => sum + (j >= 0 ? 1 : 0), 0);
  return { lines: out.map((words, l) => (words.length ? words.join(' ') : lines[l]!)), fits: heard.length ? count / heard.length : 0 };
}

/** In a book of another name, or another language, hardly any of the words stand in the same order. */
const FITS = 0.35;
/** What can be told from fewer words says nothing. */
const ENOUGH = 400;

/** So many lines show where the next one stands. */
const AROUND = 12;

/** Writes the ebook's words into the lines of a file, a few at a time, as they come. */
export class Mender {
  private done = 0;
  private words = 0;
  private fitting = 0;
  private readonly book: BookWords;
  constructor(book: BookWords) {
    this.book = book;
  }

  /** The lines with what is new among them mended. Those it returned before are not looked at again, but for the last ones. */
  mend(lines: Line[]): Line[] {
    const from = Math.max(0, this.done - AROUND);
    const news = lines.slice(from);
    const { lines: texts, fits } = mend(news.map((l) => l[2]), this.book);
    const count = news.reduce((sum, l) => sum + l[2].split(' ').length, 0);
    this.words += count;
    this.fitting += count * fits;
    this.done = lines.length;
    return [...lines.slice(0, from), ...news.map(([begin, end], i): Line => [begin, end, texts[i]!])];
  }

  /** Null: too early to say. */
  get fits(): boolean | null {
    return this.words < ENOUGH ? null : this.fitting / this.words >= FITS;
  }
  /** Of another file. */
  next(): void {
    this.done = 0;
  }
}