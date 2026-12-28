/** Plan 4.4: the word under a finger. */
import { BLOCKS } from '../../core/reading/units';

const LONGEST = 60;
const LETTERS = '[\\p{L}\\p{M}\\p{N}\\u00ad]+';
/** With what stands inside a word: don't, well-known. */
const WORD = new RegExp(`${LETTERS}(?:['’\\-‐‑]${LETTERS})*`, 'gu');

/** Written without spaces between the words. */
const NO_SPACES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;

/** The browser knows where such words end, or nobody does: a whole clause is no word to look up. */
function segmentAt(text: string, at: number): { from: number; text: string } | null {
  if (typeof Intl.Segmenter !== 'function') return null;
  const all = [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)];
  const one = all.find((s) => at < s.index + s.segment.length) ?? all.at(-1);
  return one ? { from: one.index, text: one.segment } : null;
}

const blockOf = (node: Node, body: Element): Element => {
  let e = node.parentElement;
  while (e && e !== body && !BLOCKS.has(e.localName)) e = e.parentElement;
  return e ?? body;
};

/** The word that a point in the text belongs to, also when it goes on in another element. */
export function wordIn(body: Element, node: Node, offset: number): { word: string; range: Range } | null {
  if (node.nodeType !== 3) return null;
  const block = blockOf(node, body);
  const pieces: Array<{ node: Node; start: number }> = [];
  let text = '';
  let at = -1;
  const walk = body.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.nodeType === 1) {
      if (BLOCKS.has((n as Element).localName)) text += ' ';
      continue;
    }
    if (blockOf(n, body) !== block) {
      text += ' ';
      continue;
    }
    if (n === node) at = text.length + offset;
    pieces.push({ node: n, start: text.length });
    text += n.nodeValue;
  }
  if (at < 0) return null;
  for (const m of text.matchAll(WORD)) {
    if (m.index + m[0].length < at) continue;
    if (m.index > at) return null;
    const one = NO_SPACES.test(m[0]) ? segmentAt(m[0], at - m.index) : { from: 0, text: m[0] };
    if (!one) return null;
    const start = m.index + one.from;
    const end = start + one.text.length;
    const word = one.text.replace(/\u00ad/g, '').replace(/[‐‑]/g, '-').normalize('NFC');
    if (!/\p{L}/u.test(word) || word.length > LONGEST) return null;
    const range = body.ownerDocument.createRange();
    const point = (index: number, isEnd: boolean): [Node, number] => {
      const piece = pieces.filter((p) => (isEnd ? p.start < index : p.start <= index)).at(-1)!;
      return [piece.node, index - piece.start];
    };
    range.setStart(...point(start, false));
    range.setEnd(...point(end, true));
    return { word, range };
  }
  return null;
}

/** What the page says of the language around it, in either of the two ways. */
function languageAt(from: Element | null): string {
  for (let e = from; e; e = e.parentElement) {
    const said = e.getAttribute('lang') || e.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang') || e.getAttribute('xml:lang');
    if (said) return said;
  }
  return '';
}

/** A finger is wider than a letter. */
const NEAR_PX = 10;

/** The word at this point of the document's own window. Null beside the text. */
export function wordAt(doc: Document, x: number, y: number): { word: string; range: Range; language: string } | null {
  const point = doc.caretPositionFromPoint?.(x, y);
  const old = point ? null : doc.caretRangeFromPoint?.(x, y);
  const [node, offset] = point ? [point.offsetNode, point.offset] : old ? [old.startContainer, old.startOffset] : [null, 0];
  const found = node && wordIn(doc.body, node, offset);
  if (!found) return null;
  const isHere = [...found.range.getClientRects()].some((r) => x >= r.left - NEAR_PX && x <= r.right + NEAR_PX && y >= r.top - NEAR_PX && y <= r.bottom + NEAR_PX);
  const language = languageAt(node.parentElement);
  return isHere ? { ...found, language } : null;
}
