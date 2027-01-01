/** The text of a whole book: how long its chapters are, and search (plan 4.2 Task 2). */
import { cleanChapter } from './clean';
import { NotOnDeviceError, type EbookFiles } from './ebookFiles';
import { BLOCKS, countUnits, PICTURE_UNITS, type Chapter, type TextPlace } from './units';

/** A moment when the page has nothing else to do. */
export const idle = (): Promise<void> =>
  new Promise((done) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => done(), { timeout: 500 });
    else setTimeout(done, 0);
  });

/** What kind of file a chapter is, for `cleanChapter`. */
export const chapterType = (path: string): string => (/\.svg$/i.test(path) ? 'image/svg+xml' : /\.html?$/i.test(path) ? 'text/html' : 'application/xhtml+xml');

/** A chapter's `body` as the page shows it, but on no page. */
export async function chapterBody(files: Pick<EbookFiles, 'text'>, path: string): Promise<Element> {
  return bodyOf(await files.text(path), path);
}
export const bodyOf = (text: string, path: string): Element =>
  new DOMParser().parseFromString(cleanChapter(text, chapterType(path)), 'application/xhtml+xml').body;

/**
 * Counts the chapters, one in each idle moment. `aside` ones are outside the
 * reading order and count nothing. A damaged one counts as empty; without a
 * connection it rejects with NotOnDeviceError, to be tried again.
 */
export async function countChapters(files: EbookFiles, sections: Array<{ path: string; aside?: boolean }>, signal: AbortSignal): Promise<Chapter[]> {
  const chapters: Chapter[] = [];
  for (const { path, aside } of sections) {
    signal.throwIfAborted();
    let units = 0;
    if (!aside) {
      await idle();
      try {
        units = countUnits(await chapterBody(files, path));
      } catch (err) {
        if (err instanceof NotOnDeviceError) throw err;
        units = 1;
      }
    }
    chapters.push({ path, units });
  }
  signal.throwIfAborted();
  return chapters;
}

/** Their lengths before they are counted: markup takes about four parts in ten. */
export function guessChapters(files: Pick<EbookFiles, 'size'>, sections: Array<{ path: string; aside?: boolean }>): Chapter[] {
  return sections.map(({ path, aside }) => ({ path, units: aside ? 0 : Math.max(1, Math.round(files.size(path) * 0.6)) }));
}

export interface Hit {
  place: TextPlace;
  /** How far it goes. */
  units: number;
  before: string;
  match: string;
  after: string;
}

/** In a whole book. More than that is no help, and slow to show. */
export const MOST_HITS = 500;
const MOST_IN_CHAPTER = 200;
const AROUND = 40;
/** Between two blocks: no word goes across. */
const BORDER = '\n';

/** The text as it reads, with the unit of each of its characters. `onElement`: hears where each element begins in it. */
export function plainText(body: Element, onElement?: (element: Element, at: number) => void): { text: string; units: number[] } {
  const parts: string[] = [];
  const units: number[] = [];
  let unit = 0;
  let last = BORDER;
  const add = (char: string): void => {
    // White space of any kind and length is one space, and none beside a border.
    if (char === ' ' && (last === ' ' || last === BORDER)) return;
    if (char === BORDER && last === BORDER) return;
    parts.push(char);
    units.push(unit);
    last = char;
  };
  const walk = (node: Node): void => {
    if (node.nodeType === 3 || node.nodeType === 4) {
      for (const char of node.nodeValue!.split('')) {
        add(/\s/.test(char) ? ' ' : char);
        unit++;
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const name = (node as Element).localName;
    if (name === 'style' || name === 'script') return;
    // As `countUnits` does.
    if (name === 'img' || name === 'svg' || name === 'video' || (name === 'math' && !node.textContent?.trim())) {
      unit += PICTURE_UNITS;
      return;
    }
    const block = BLOCKS.has(name);
    if (block) add(BORDER);
    onElement?.(node as Element, parts.length);
    node.childNodes.forEach(walk);
    if (block) add(BORDER);
  };
  walk(body);
  return { text: parts.join(''), units };
}

/** Without case and accents, and for each character where it came from. */
function fold(text: string): { folded: string; from: number[] } {
  let folded = '';
  const from: number[] = [];
  let at = 0;
  for (const char of text) {
    const plain = char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\u00ad/g, '');
    for (let i = 0; i < plain.length; i++) from.push(at);
    folded += plain;
    at += char.length;
  }
  from.push(at);
  return { folded, from };
}

/** What is looked for, in the form that `hitsIn` takes. Empty: nothing. */
export const wantedIn = (query: string): string => fold(query.replace(/\s+/g, ' ').trim()).folded;

/** The same as `fold` does, for a long text at once. Only tells whether something is in it, not where. */
const MARKS = /\p{M}/gu;
export const mayHold = (text: string, wanted: string): boolean =>
  text.normalize('NFD').replace(MARKS, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\u00ad/g, '').toLowerCase().replaceAll('ς', 'σ').includes(wanted.replaceAll('ς', 'σ'));

/** In the text of one chapter. `unitAt`: the unit of a character of it. `around`: so many characters show on each side. */
export function hitsIn(chapter: number, text: string, unitAt: (at: number) => number, wanted: string, most: number, around = AROUND): Hit[] {
  const { folded, from } = fold(text);
  const hits: Hit[] = [];
  const shown = (s: string): string => s.replaceAll(BORDER, ' ');
  for (let at = folded.indexOf(wanted); at >= 0 && hits.length < most; at = folded.indexOf(wanted, at + wanted.length)) {
    const start = from[at]!;
    let end = from[at + wanted.length]!;
    if (end <= start) end = start + 1;
    hits.push({
      place: { chapter, unit: unitAt(start) },
      units: unitAt(end - 1) - unitAt(start) + 1,
      before: shown(text.slice(Math.max(0, start - around), start)).trimStart(),
      match: text.slice(start, end),
      after: shown(text.slice(end, end + around)).trimEnd(),
    });
  }
  return hits;
}

/**
 * Looks through the book, chapter by chapter in reading order. Chapters without a hit aren't
 * named, but those that aren't on this device are (`notHere`). Ends after `MOST_HITS`.
 */
export async function* searchBook(
  files: EbookFiles,
  chapters: Chapter[],
  query: string,
  signal: AbortSignal,
): AsyncGenerator<{ chapter: number; hits: Hit[]; notHere?: true }> {
  const wanted = wantedIn(query);
  if (!wanted) return;
  let room = MOST_HITS;
  for (const [chapter, { path }] of chapters.entries()) {
    await idle();
    if (signal.aborted) return;
    let body: Element;
    try {
      body = await chapterBody(files, path);
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof NotOnDeviceError) yield { chapter, hits: [], notHere: true };
      continue; // the others can still be searched
    }
    const { text, units } = plainText(body);
    const hits = hitsIn(chapter, text, (at) => units[at]!, wanted, Math.min(room, MOST_IN_CHAPTER));
    if (signal.aborted) return;
    if (hits.length) yield { chapter, hits };
    room -= hits.length;
    if (room <= 0) return;
  }
}
