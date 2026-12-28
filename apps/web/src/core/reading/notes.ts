/** Plan 4.4: footnotes and endnotes. Which link is a note's mark, and what the note says. */
import { linesOf } from '../dictionary/plain';
import { BLOCKS, unitsBefore, type TextPlace } from './units';

export interface Note {
  /** As it stands in the text: 12, or a star. */
  mark: string;
  paragraphs: string[];
  place: TextPlace;
}

const OPS = 'http://www.idpf.org/2007/ops';
const NOTES = new Set(['footnote', 'endnote', 'rearnote', 'note', 'doc-footnote', 'doc-endnote']);
const typesOf = (e: Element): string[] => `${e.getAttributeNS(OPS, 'type') ?? e.getAttribute('epub:type') ?? ''} ${e.getAttribute('role') ?? ''}`.toLowerCase().split(/\s+/);
const saysNote = (e: Element): boolean => typesOf(e).some((t) => NOTES.has(t));
const isMark = (e: Element): boolean => typesOf(e).some((t) => t === 'noteref' || t === 'doc-noteref');
const isBack = (e: Element): boolean => typesOf(e).some((t) => t === 'backlink' || t === 'doc-backlink');

const up = (from: Element, is: (e: Element) => boolean): Element | null => {
  for (let e: Element | null = from; e && e.localName !== 'body'; e = e.parentElement) if (is(e)) return e;
  return null;
};
const blockOf = (e: Element): Element => up(e, (b) => BLOCKS.has(b.localName) && b.localName !== 'br') ?? e.ownerDocument.body;
const textOf = (n: Node): string => (n.textContent ?? '').replace(/\s+/g, ' ').trim();

const SHORT = /^[[(]?(?:\d{1,4}|[*†‡§¶]{1,3}|[a-z]|[ivxlc]{1,6})[\])]?\.?$/i;
const BRACKETED = /^[[(].*[\])]$/;
const RETURNS = /^(?:[↩↑⤴⏎^←\ufe0e\ufe0f\s]+|back|return)$/i;

function isRaised(link: Element): boolean {
  if (link.closest('sup') || link.querySelector('sup')) return true;
  const align = link.ownerDocument.defaultView?.getComputedStyle(link).verticalAlign;
  return align === 'super' || align === 'top' || align === 'text-top';
}
/** Nothing stands before it in its line: the number of a note, which leads back. */
function isFirst(link: Element): boolean {
  const range = link.ownerDocument.createRange();
  range.setStart(blockOf(link), 0);
  range.setEndBefore(link);
  return range.toString().trim() === '';
}

/** 0: a link like others. 1: a note's, if what it leads to is no heading. 2: it says so itself. */
export function markOf(link: Element): 0 | 1 | 2 {
  if (isMark(link)) return 2;
  const text = textOf(link);
  if (isBack(link) || up(link, saysNote) || !SHORT.test(text) || isFirst(link)) return 0;
  return isRaised(link) || BRACKETED.test(text) ? 1 : 0;
}

const LONGEST = 5000;

/** The element that holds the whole note, for the one that the link names. */
function whole(target: Element): Element[] | null {
  const said = up(target, saysNote);
  if (said) return [said];
  if (up(target, (e) => /^h[1-6]$/.test(e.localName))) return null;
  let block = blockOf(target);
  // An empty anchor stands before its note.
  if (block !== target && !textOf(target) && (block.localName === 'body' || block.localName === 'section' || block.localName === 'div') && target.nextElementSibling) block = target.nextElementSibling;
  if (block.localName === 'td' || block.localName === 'th') block = block.closest('tr') ?? block;
  if (block.localName !== 'dt') return [block];
  const parts = [block];
  for (let next = block.nextElementSibling; next?.localName === 'dd'; next = next.nextElementSibling) parts.push(next);
  return parts;
}

/** What the note says, or null when the link is better followed: there is no text, or a whole chapter. */
export function noteFrom(link: Element, body: Element, target: Element, chapter: number): Note | null {
  const kind = markOf(link);
  if ((!kind && (!up(target, saysNote) || up(link, saysNote) || isBack(link))) || target === body) return null;
  const parts = whole(target);
  if (!parts || parts.includes(body)) return null;
  const mark = textOf(link).replace(/^[[(]|[\])]?\.?$/g, '');
  const paragraphs = parts.flatMap((part) => {
    const copy = part.cloneNode(true) as Element;
    for (const a of [...copy.querySelectorAll('a')]) {
      const text = textOf(a);
      if (isBack(a) || RETURNS.test(text) || (SHORT.test(text) && isFirstIn(copy, a))) a.remove();
    }
    return linesOf(copy).split('\n');
  });
  // The number once more, now that its link is gone.
  if (paragraphs[0] !== undefined) paragraphs[0] = paragraphs[0].replace(/^[\s.:)\]]+/, '');
  if (/^(?:[\d*†‡§¶]+)$/.test(mark) && paragraphs[0]?.startsWith(mark)) paragraphs[0] = paragraphs[0].slice(mark.length).replace(/^[\s.:)\]]+/, '');
  const said = paragraphs.filter(Boolean);
  const length = said.reduce((sum, p) => sum + p.length, 0);
  if (!length || length > LONGEST) return null;
  const at = parts[0]!;
  return { mark, paragraphs: said, place: { chapter, unit: unitsBefore(body, at.parentNode!, [...at.parentNode!.childNodes].indexOf(at)) } };
}
function isFirstIn(root: Element, a: Element): boolean {
  const range = a.ownerDocument.createRange();
  range.setStart(root, 0);
  range.setEndBefore(a);
  return range.toString().trim() === '';
}
