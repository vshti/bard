/** Plan 4.4: the word under a finger. */
import { BLOCKS } from '../../core/reading/units';

const LONGEST = 60;
const LETTERS = '[\\p{L}\\p{M}\\p{N}\\u00ad]+';
/** With what stands inside a word: don't, well-known. */
const WORD = new RegExp(`${LETTERS}(?:['’\\-‐‑]${LETTERS})*`, 'gu');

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
    const end = m.index + m[0].length;
    if (end < at) continue;
    if (m.index > at) return null;
    const word = m[0].replace(/\u00ad/g, '').replace(/[‐‑]/g, '-').normalize('NFC');
    if (!/\p{L}/u.test(word) || word.length > LONGEST) return null;
    const range = body.ownerDocument.createRange();
    const point = (index: number, isEnd: boolean): [Node, number] => {
      const piece = pieces.filter((p) => (isEnd ? p.start < index : p.start <= index)).at(-1)!;
      return [piece.node, index - piece.start];
    };
    range.setStart(...point(m.index, false));
    range.setEnd(...point(end, true));
    return { word, range };
  }
  return null;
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
  const language = node.parentElement?.closest('[lang]')?.getAttribute('lang') ?? '';
  return isHere ? { ...found, language } : null;
}
