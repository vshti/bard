/** The text of an ebook as it is searched without opening it: no pictures, no markup, and where each letter is. */
import { chapterBody, hitsIn, mayHold, plainText, wantedIn, type Hit } from './bookText';
import type { EbookFiles } from './ebookFiles';
import type { Chapter, TextPlace } from './units';

export interface BookWords {
  v: 1;
  /** The version of the EPUB that it is of. */
  key: string;
  chapters: Array<Chapter & { text: string; /** Where the units don't go on by one: the letter and its unit, in turn. */ jumps: number[] }>;
  toc: Array<{ title: string; place: TextPlace }>;
}

export function jumpsOf(units: number[]): number[] {
  const jumps: number[] = [];
  let next = 0;
  units.forEach((unit, at) => {
    if (unit !== next) jumps.push(at, unit);
    next = unit + 1;
  });
  return jumps;
}

/** The unit of the letter at `at`. */
export function unitAt(jumps: number[], at: number): number {
  let low = 0;
  let high = jumps.length / 2;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (jumps[mid * 2]! <= at) low = mid + 1;
    else high = mid;
  }
  return low === 0 ? at : jumps[low * 2 - 1]! + at - jumps[low * 2 - 2]!;
}

/** Reads all chapters. One that is damaged has no text; any other trouble rejects. */
export async function readWords(files: Pick<EbookFiles, 'text'>, list: Chapter[], rest: () => Promise<void>, isTrouble: (err: unknown) => boolean): Promise<BookWords['chapters']> {
  const chapters: BookWords['chapters'] = [];
  for (const chapter of list) {
    await rest();
    try {
      const { text, units } = plainText(await chapterBody(files, chapter.path));
      chapters.push({ ...chapter, text, jumps: jumpsOf(units) });
    } catch (err) {
      if (isTrouble(err)) throw err;
      chapters.push({ ...chapter, text: '', jumps: [] });
    }
  }
  return chapters;
}

const AROUND = 70;
/** Whole words: what is cut in the middle goes, and says so. */
const fromWord = (s: string): string => (s.length < AROUND ? s : `…${s.slice(s.indexOf(' ') + 1)}`);
const toWord = (s: string): string => (s.length < AROUND || !s.includes(' ') ? s : `${s.slice(0, s.lastIndexOf(' '))}…`);

export function searchWords({ chapters }: BookWords, query: string, most: number): Hit[] {
  const wanted = wantedIn(query);
  const hits: Hit[] = [];
  if (!wanted) return hits;
  for (const [i, { text, jumps }] of chapters.entries()) {
    if (hits.length >= most) break;
    // To find the very letters takes far longer than to know that there are none.
    if (mayHold(text, wanted)) hits.push(...hitsIn(i, text, (at) => unitAt(jumps, at), wanted, most - hits.length, AROUND));
  }
  return hits.map((h) => ({ ...h, before: fromWord(h.before), after: toWord(h.after) }));
}
