/** The text of a whole book: how long its chapters are, and search (plan 4.2 Task 2). */
import { cleanChapter } from './clean';
import { NotOnDeviceError, type EbookFiles } from './ebookFiles';
import { countUnits, PICTURE_UNITS, type Chapter, type TextPlace } from './units';

/** A moment when the page has nothing else to do. */
const idle = (): Promise<void> =>
  new Promise((done) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => done(), { timeout: 500 });
    else setTimeout(done, 0);
  });

/** What kind of file a chapter is, for `cleanChapter`. */
export const chapterType = (path: string): string => (/\.svg$/i.test(path) ? 'image/svg+xml' : /\.html?$/i.test(path) ? 'text/html' : 'application/xhtml+xml');

/** A chapter's `body` as the page shows it, but on no page. */
export async function chapterBody(files: EbookFiles, path: string): Promise<Element> {
  const source = cleanChapter(await files.text(path), chapterType(path));
  return new DOMParser().parseFromString(source, 'application/xhtml+xml').body;
}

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
const BLOCKS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'caption', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer', 'h1', 'h2',
  'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);
/** Between two blocks: no word goes across. */
const BORDER = '\n';

/** The text as it reads, with the unit of each of its characters. */
function plainText(body: Element): { text: string; units: number[] } {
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
  const { folded: wanted } = fold(query.replace(/\s+/g, ' ').trim());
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
    const { folded, from } = fold(text);
    const hits: Hit[] = [];
    for (let at = folded.indexOf(wanted); at >= 0 && hits.length < Math.min(room, MOST_IN_CHAPTER); at = folded.indexOf(wanted, at + wanted.length)) {
      const start = from[at]!;
      let end = from[at + wanted.length]!;
      if (end <= start) end = start + 1;
      const shown = (s: string): string => s.replaceAll(BORDER, ' ');
      hits.push({
        place: { chapter, unit: units[start]! },
        units: units[end - 1]! - units[start]! + 1,
        before: shown(text.slice(Math.max(0, start - AROUND), start)).trimStart(),
        match: text.slice(start, end),
        after: shown(text.slice(end, end + AROUND)).trimEnd(),
      });
    }
    if (signal.aborted) return;
    if (hits.length) yield { chapter, hits };
    room -= hits.length;
    if (room <= 0) return;
  }
}
