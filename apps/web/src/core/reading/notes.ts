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
  // The style is often that of an element around it, or of the only one in it.
  const around: Element[] = [link];
  for (let e = link.parentElement; e && !BLOCKS.has(e.localName) && e.localName !== 'body'; e = e.parentElement) around.push(e);
  for (let e = link.firstElementChild; e && textOf(e) === textOf(link); e = e.firstElementChild) around.push(e);
  return around.some((e) => {
    const align = link.ownerDocument.defaultView?.getComputedStyle(e).verticalAlign ?? '';
    return align === 'super' || align === 'top' || align === 'text-top' || parseFloat(align) > 0;
  });
}
/** Nothing stands before it in its line, or only other ways back (^ a b): the number of a note, which leads back. */
function isFirst(link: Element, line: Element = blockOf(link)): boolean {
  const range = link.ownerDocument.createRange();
  range.setStart(line, 0);
  range.setEndBefore(link);
  return /^\s*[[(]?\s*$|^\s*[\^↑](?:[\s,]|\b[a-z]\b)*$/.test(range.toString());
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

/** A number, a star … as notes begin with. */
const NUMBER = /^\s*(?:[[(](?:\d{1,4}|[*†‡§¶]{1,3})[\])]|\d{1,4}(?!\d|[.,]\d)|[*†‡§¶]{1,3})/;

/** The paragraphs that go with a numbered one, when their element holds this one note. */
function withRest(block: Element): Element {
  const holder = block.parentElement;
  if (!holder || !['div', 'li', 'aside'].includes(holder.localName) || !NUMBER.test(textOf(block))) return block;
  if (!textOf(holder).startsWith(textOf(block))) return block;
  for (let next = block.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.id || next.querySelector('[id]') || NUMBER.test(textOf(next)) || /^h[1-6]$/.test(next.localName)) return block;
  }
  return holder;
}

/** Of notes in one paragraph, a line for each, the part that is this one. Null: it holds just one. Another one can be led to; a line that only begins with a year is of this one. */
function lineOf(block: Element, target: Element): Element | null {
  const starts = [...block.querySelectorAll('br')].map((br) => {
    let line = '';
    let isNamed: boolean | null = null;
    for (let next = br.nextSibling; next && next.nodeName.toLowerCase() !== 'br'; next = next.nextSibling) {
      line += next.textContent;
      if (next.nodeType === 1) isNamed ??= next.nodeName.toLowerCase() === 'a' || !!(next as Element).id;
      else if (textOf(next)) isNamed ??= false;
    }
    return isNamed && NUMBER.test(line) ? br.nextSibling : null;
  }).filter((n) => n !== null);
  if (!starts.length) return null;
  const range = block.ownerDocument.createRange();
  range.selectNodeContents(block);
  for (const start of starts) {
    if (start === target || start.contains(target) || start.compareDocumentPosition(target) & 4) range.setStartBefore(start);
    else {
      range.setEndBefore(start);
      break;
    }
  }
  const line = block.cloneNode(false) as Element;
  line.append(range.cloneContents());
  return line;
}

/** What the note says, or null when the link is better followed: there is no text, or a whole chapter. */
export function noteFrom(link: Element, body: Element, target: Element, chapter: number): Note | null {
  const kind = markOf(link);
  if ((!kind && (!up(target, saysNote) || up(link, saysNote) || isBack(link))) || target === body) return null;
  const found = whole(target);
  if (!found || found.includes(body)) return null;
  const parts = found.length > 1 || up(target, saysNote) ? found : [lineOf(found[0]!, target) ?? withRest(found[0]!)];
  const mark = textOf(link).replace(/^[[(]|[\])]?\.?$/g, '');
  let isBare = false; // its number was a link, and is gone
  const paragraphs = parts.flatMap((part) => {
    const copy = part.cloneNode(true) as Element;
    for (const a of [...copy.querySelectorAll('a')]) {
      const text = textOf(a);
      const isNumber = SHORT.test(text) && isFirst(a, copy);
      if (isNumber) isBare = true;
      if (isBack(a) || RETURNS.test(text) || isNumber) a.remove();
    }
    return linesOf(copy).split('\n');
  });
  const first = paragraphs[0] ?? '';
  // A year that the note begins with is not its number.
  if (isBare) paragraphs[0] = first.replace(/^\s*(?:[[(]\s*[\])])?(?:[.:)\]](?!\.))?\s*/, '');
  else if (/^[\d*†‡§¶]+$/.test(mark)) {
    const number = new RegExp(`^\\s*[[(]?${mark.replace(/\*/g, '\\*')}(?!\\d|[.,]\\d)[\\])]?(?:[.:](?!\\.))?\\s*`);
    paragraphs[0] = first.replace(number, '');
  }
  const said = paragraphs.filter(Boolean);
  const length = said.reduce((sum, p) => sum + p.length, 0);
  if (!length || length > LONGEST) return null;
  const at = found[0]!;
  return { mark, paragraphs: said, place: { chapter, unit: unitsBefore(body, at.parentNode!, [...at.parentNode!.childNodes].indexOf(at)) } };
}
