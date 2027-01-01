/**
 * Where a reader is in a book's text, as a number that is the same on every
 * device and at every size (plan 4.2 Task 2).
 *
 * A chapter is counted in units: one for each character, a round thousand for
 * a picture. The sync engine knows places as a file and a time in it, so a unit
 * stands for 60 ms: a page of 1,500 units is a minute and a half.
 */
import { bookMsAt, findPlace, type BookParts, type FilePlace, type Place } from '../sync/place';

/** One character, on the time scale of places. */
export const UNIT_MS = 60;
export const PICTURE_UNITS = 1000;
export const PAGE_UNITS = 1500;

export interface Chapter {
  path: string;
  /** 0 for a page outside the reading order, such as notes: it adds nothing to the book. */
  units: number;
}

/** Elements that begin a new line. */
export const BLOCKS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'caption', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer', 'h1', 'h2',
  'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

/** A chapter by its number, and a unit in it. */
export interface TextPlace {
  chapter: number;
  unit: number;
}

/** What is counted, in reading order: a piece of text, or a picture as one. */
interface Atom {
  node: Node;
  units: number;
  text: boolean;
}

function isPicture(el: Element): boolean {
  const name = el.localName;
  return name === 'img' || name === 'svg' || name === 'video' || (name === 'math' && !el.textContent?.trim());
}

function* atomsOf(root: Node): Generator<Atom> {
  for (let node = root.firstChild; node; ) {
    let inside = false;
    if (node.nodeType === 3 || node.nodeType === 4) {
      yield { node, units: node.nodeValue!.length, text: true };
    } else if (node.nodeType === 1) {
      const el = node as Element;
      if (isPicture(el)) yield { node, units: PICTURE_UNITS, text: false };
      else inside = el.localName !== 'style' && el.localName !== 'script';
    }
    if (inside && node.firstChild) {
      node = node.firstChild;
      continue;
    }
    while (node && !node.nextSibling) {
      node = node.parentNode === root ? null : (node.parentNode as ChildNode | null);
    }
    node = node?.nextSibling ?? null;
  }
}

/** At least 1, so that an empty chapter is a place too. */
export function countUnits(root: Node): number {
  let units = 0;
  for (const atom of atomsOf(root)) units += atom.units;
  return Math.max(1, units);
}

/** How much of the chapter is before this point of its page. */
export function unitsBefore(root: Node, container: Node, offset: number): number {
  const isText = container.nodeType === 3 || container.nodeType === 4;
  // The first node after the point; null: the point is at the end.
  let after: Node | null = isText ? container : (container.childNodes[offset] ?? null);
  if (!after) {
    for (let up: Node | null = container; up && up !== root; up = up.parentNode) {
      if (up.nextSibling) {
        after = up.nextSibling;
        break;
      }
    }
  }
  let units = 0;
  for (const { node, units: own, text } of atomsOf(root)) {
    if (after) {
      if (node === container && isText) return units + Math.min(offset, own);
      if (node === after || (!text && node.contains(after))) return units;
      // Past it: the point is somewhere that isn't counted.
      if (after.compareDocumentPosition(node) & 4) return units;
    }
    units += own;
  }
  return units;
}

/** What an element takes up in its chapter. */
export interface Span {
  from: number;
  to: number;
  /** Its paragraph, heading or the like. */
  block: Element;
  text: string;
}

/** The elements with these ids, in one walk. Of two with the same id the first counts, as for a link. */
export function spansOf(root: Element, ids: ReadonlySet<string>): Map<string, Span> {
  const spans = new Map<string, Span>();
  const atoms = atomsOf(root);
  let atom = atoms.next();
  let units = 0;
  const upTo = (isPast: (node: Node) => boolean): number => {
    while (!atom.done && !isPast(atom.value.node)) {
      units += atom.value.units;
      atom = atoms.next();
    }
    return units;
  };
  /** Begun, and not yet ended: each lies in the one before it. */
  const open: Array<{ el: Element; span: Span }> = [];
  const close = (next: Element | null): void => {
    while (open.length > 0 && !(next && open.at(-1)!.el.contains(next))) {
      const { el, span } = open.pop()!;
      span.to = upTo((node) => !el.contains(node) && !!(el.compareDocumentPosition(node) & 4));
    }
  };
  const elements = [root, ...root.querySelectorAll('[id]')];
  for (const el of elements) {
    if (!ids.has(el.id) || spans.has(el.id)) continue;
    close(el);
    // Inside a picture: the picture.
    const from = upTo((node) => node === el || el.contains(node) || node.contains(el) || !!(el.compareDocumentPosition(node) & 4));
    let block: Element = el;
    while (block !== root && !BLOCKS.has(block.localName) && block.parentElement) block = block.parentElement;
    const span: Span = { from, to: from, block, text: el.textContent ?? '' };
    spans.set(el.id, span);
    open.push({ el, span });
  }
  close(null);
  return spans;
}

/** The point at this unit, collapsed. Past the end: the end of the last piece. */
export function rangeAt(root: Node, unit: number): Range {
  const range = (root.ownerDocument ?? (root as Document)).createRange();
  let before = 0;
  let last: Atom | null = null;
  for (const atom of atomsOf(root)) {
    if (unit < before + atom.units) {
      setTo(range, atom, Math.max(0, unit - before));
      return range;
    }
    before += atom.units;
    last = atom;
  }
  if (last?.text) range.setStart(last.node, last.units);
  else if (last) range.setStartBefore(last.node);
  else range.setStart(root, 0);
  range.collapse(true);
  return range;
}

/** The words from one unit to another, as one line. */
export function textIn(root: Node, from: number, to: number): string {
  const range = rangeAt(root, from);
  const end = rangeAt(root, to);
  range.setEnd(end.startContainer, end.startOffset);
  return range.toString().replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim();
}

/** What `textIn` says of each of these, in one walk: for all the sentences of a chapter. */
export function textsIn(root: Node, spans: Array<{ from: number; to: number }>): string[] {
  let all = '';
  // For a picture something that goes again.
  for (const { node, units, text } of atomsOf(root)) all += text ? node.nodeValue! : '\u00ad'.repeat(units);
  return spans.map(({ from, to }) => all.slice(from, to).replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim());
}

function setTo(range: Range, { node, text }: Atom, offset: number): void {
  if (!text) range.setStartBefore(node);
  else {
    const value = node.nodeValue!;
    // Never between the two halves of one character.
    const half = /[\udc00-\udfff]/.test(value[offset] ?? '') && /[\ud800-\udbff]/.test(value[offset - 1] ?? '');
    range.setStart(node, half ? offset - 1 : offset);
  }
  range.collapse(true);
}

/**
 * What to bring into view for a unit: the first thing at or after it that has
 * a place on the screen. White space between paragraphs has none.
 */
export function visibleAt(root: Node, unit: number): Range | Element {
  const doc = root.ownerDocument ?? (root as Document);
  let before = 0;
  let nearest: Range | Element | null = null;
  for (const atom of atomsOf(root)) {
    const end = before + atom.units;
    if (end > unit || (end === unit && atom.units === 0)) {
      let found: Range | Element | null = null;
      if (atom.text) {
        const value = atom.node.nodeValue!;
        let at = Math.max(0, unit - before);
        while (at < value.length && /\s/.test(value[at]!)) at++;
        if (at < value.length) {
          found = doc.createRange();
          setTo(found, atom, at);
          found.setEnd(atom.node, Math.min(value.length, at + (/[\ud800-\udbff]/.test(value[at]!) ? 2 : 1)));
        }
      } else found = atom.node as Element;
      if (found) {
        nearest ??= found;
        if ((found.getClientRects?.().length ?? 1) > 0) return found;
      }
    }
    before = end;
  }
  if (nearest) return nearest;
  // The unit is at the end: the last thing there is.
  const range = rangeAt(root, Math.max(0, Math.min(unit, before) - 1));
  return range;
}

/** The file of a place in an ebook: a chapter's file inside the EPUB. */
export const chapterFileId = (epubId: string, path: string): string => `${epubId}!${path}`;

const TEXT_FILE = /\.(?:xhtml|html?|xml|svg)$/i;
/** Whether it is a place in the sound of an ebook, not in its text. */
export function isHeard(p: Pick<Place, 'partFileId'>): boolean {
  const at = p.partFileId?.indexOf('!') ?? -1;
  return at > 0 && !TEXT_FILE.test(p.partFileId!);
}

/** The chapters as the files of a book. `counted`: their lengths are the real ones. */
export function partsOf(epubId: string, chapters: Chapter[], counted: boolean): BookParts {
  const parts = chapters.map((c) => ({ fileId: chapterFileId(epubId, c.path), durationMs: c.units * UNIT_MS }));
  // A place that was heard has its time in the text with it: that is enough to find the page.
  const translate = (p: Place): Place => {
    if (!isHeard(p) || !counted) return p;
    const { partIndex, offsetMs } = findPlace(p, parts);
    const fileId = parts[partIndex]?.fileId;
    return fileId ? { partFileId: fileId, partOffsetMs: offsetMs, bookPositionMs: p.bookPositionMs } : p;
  };
  return { parts, read: counted, translate };
}

export function toFilePlace(p: TextPlace, epubId: string, chapters: Chapter[]): FilePlace {
  const { parts } = partsOf(epubId, chapters, true);
  const partOffsetMs = p.unit * UNIT_MS;
  return {
    partFileId: parts[p.chapter]?.fileId ?? '',
    partOffsetMs,
    bookPositionMs: bookMsAt(p.chapter, partOffsetMs, parts),
  };
}

/** By its file. When that isn't in the book (any more): by its time in the book. */
export function toTextPlace(p: Place, epubId: string, chapters: Chapter[]): TextPlace {
  const { partIndex, offsetMs } = findPlace(p, partsOf(epubId, chapters, true).parts);
  return { chapter: partIndex, unit: Math.round(offsetMs / UNIT_MS) };
}

/** 1, 2, …: the same on every device, whatever the size of the letters. */
export function pageOf(bookMs: number): number {
  return Math.floor(Math.max(0, bookMs) / (PAGE_UNITS * UNIT_MS)) + 1;
}
