/**
 * Plan 4.4: dictionaries in StarDict's format, for looking words up without a connection. `.ifo` says what there is,
 * `.idx` holds each word with where its text lies in `.dict`, `.syn` other words for entries. The files are unpacked
 * already. Any number in them can be wrong.
 */
import { plainText, tidy } from './plain';
import { core, languageOf, straight } from './words';

export interface Info {
  name: string;
  words: number;
  /** Bytes of an offset. */
  wide: 4 | 8;
  /** The kinds of all texts; without it each text says its own. */
  kinds: string;
}

export function readInfo(ifo: string): Info | null {
  const [first, ...lines] = ifo.replace(/^\ufeff/, '').split(/\r?\n/);
  if (!first?.startsWith("StarDict's dict ifo file")) return null;
  const said = new Map(lines.flatMap((l) => (l.includes('=') ? [[l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()] as const] : [])));
  return {
    name: tidy(said.get('bookname') ?? '').slice(0, 80) || 'Dictionary',
    words: Math.max(0, parseInt(said.get('wordcount') ?? '', 10) || 0),
    wide: said.get('idxoffsetbits') === '64' ? 8 : 4,
    kinds: said.get('sametypesequence') ?? '',
  };
}

export interface StarDict {
  info: Info;
  index: Uint8Array;
  synonyms: Uint8Array | null;
  texts: Blob;
}

/** Letters A to Z as small ones; the other bytes stay. */
const small = (byte: number): number => (byte >= 65 && byte <= 90 ? byte + 32 : byte);

/**
 * Goes through a list of words, each with `tail` bytes after its end, and tells of those that are asked for. The whole
 * list each time: that takes a moment only, needs no table in memory, and works for lists that are out of order.
 */
function search(bytes: Uint8Array, tail: number, wanted: Uint8Array[], found: (which: number, at: number, isExact: boolean, start: number) => void): void {
  let start = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(0, start);
    if (end < 0 || end + 1 + tail > bytes.length) return;
    for (let w = 0; w < wanted.length; w++) {
      const word = wanted[w]!;
      if (word.length !== end - start) continue;
      let i = 0;
      let isExact = true;
      for (; i < word.length; i++) {
        const byte = bytes[start + i]!;
        if (byte === word[i]) continue;
        if (small(byte) !== small(word[i]!)) break;
        isExact = false;
      }
      if (i === word.length) found(w, end + 1, isExact, start);
    }
    start = end + 1 + tail;
  }
}

const MOST_FOUND = 6;
const LARGEST_TEXT = 200_000;
/** Kinds of text: plain, and those with marks in them. Others are sounds, pictures and names of files. */
const PLAIN = 'mlty';
const MARKED = 'hgxkw';

function textsIn(bytes: Uint8Array, kinds: string): string {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: string[] = [];
  let at = 0;
  for (let i = 0; at < bytes.length && (!kinds || i < kinds.length); i++) {
    const kind = kinds ? kinds[i]! : String.fromCharCode(bytes[at++]!);
    const isLast = !!kinds && i === kinds.length - 1;
    let end = bytes.length;
    let next = end;
    if (kind >= 'A' && kind <= 'Z') {
      if (!isLast) {
        if (at + 4 > bytes.length) break;
        end = Math.min(bytes.length, at + 4 + v.getUint32(at));
        at += 4;
        next = end;
      }
    } else if (!isLast) {
      const zero = bytes.indexOf(0, at);
      if (zero >= 0) [end, next] = [zero, zero + 1];
    }
    const text = (): string => new TextDecoder().decode(bytes.subarray(at, end));
    if (PLAIN.includes(kind)) out.push(tidy(text().replace(/\0+$/, '')));
    // XDXF breaks lines as they stand.
    else if (MARKED.includes(kind)) out.push(plainText(kind === 'x' ? text().replace(/\n/g, '<br>') : text()));
    at = next;
  }
  return out.filter(Boolean).join('\n');
}

/** The texts for the first of `words` that the dictionary has. The same spelling comes before another in capitals. */
export async function lookUp({ info, index, synonyms, texts }: StarDict, words: string[]): Promise<Array<{ word: string; text: string }>> {
  const encoder = new TextEncoder();
  const wanted = words.map((w) => encoder.encode(w));
  const tail = info.wide + 4;
  type Found = { which: number; at: number; isExact: boolean; start: number };
  const found: Found[] = [];
  search(index, tail, wanted, (which, at, isExact, start) => void found.push({ which, at, isExact, start }));
  if (synonyms) {
    const view = new DataView(synonyms.buffer, synonyms.byteOffset, synonyms.byteLength);
    const numbers = new Map<number, Pick<Found, 'which' | 'isExact'>>();
    search(synonyms, 4, wanted, (which, at, isExact) => void numbers.set(view.getUint32(at), { which, isExact }));
    if (numbers.size) {
      let number = 0;
      for (let start = 0; start < index.length; number++) {
        const end = index.indexOf(0, start);
        if (end < 0 || end + 1 + tail > index.length) break;
        const hit = numbers.get(number);
        if (hit) found.push({ ...hit, at: end + 1, start });
        start = end + 1 + tail;
      }
    }
  }
  if (!found.length) return [];
  const first = Math.min(...found.map((f) => f.which));
  const ofFirst = found.filter((f) => f.which === first);
  const exact = ofFirst.filter((f) => f.isExact);
  const view = new DataView(index.buffer, index.byteOffset, index.byteLength);
  const out: Array<{ word: string; text: string }> = [];
  const seen = new Set<string>();
  for (const { at, start } of (exact.length ? exact : ofFirst).slice(0, MOST_FOUND)) {
    const offset = info.wide === 8 ? Number(view.getBigUint64(at)) : view.getUint32(at);
    const size = view.getUint32(at + info.wide);
    if (offset + size > texts.size || seen.has(`${offset}`)) continue;
    seen.add(`${offset}`);
    const text = textsIn(new Uint8Array(await texts.slice(offset, offset + Math.min(size, LARGEST_TEXT)).arrayBuffer()), info.kinds);
    if (text) out.push({ word: new TextDecoder().decode(index.subarray(start, at - 1)), text });
  }
  return out;
}

const VOWEL = /[aeiouy]/;
/** The word, without a capital, and what it can be a form of. English only: others would be guessed. */
export function formsOf(word: string, tag: string): string[] {
  const lower = word.toLocaleLowerCase();
  const language = languageOf(tag);
  const less = core(word, language);
  const forms = [word, lower, straight(word), straight(lower), ...(less ? [less, less.toLocaleLowerCase()] : [])];
  if (language !== 'en' || !/^[a-z'’ʼ-]+$/.test(lower)) return [...new Set(forms)];
  const w = (less ?? straight(word)).toLocaleLowerCase();
  forms.push(w);
  const add = (...more: string[]): void => void forms.push(...more.filter((f) => f.length > 1 && VOWEL.test(f)));
  const ending = (end: string, ...others: string[]): void => {
    if (!w.endsWith(end) || w.length < end.length + 2) return;
    const stem = w.slice(0, -end.length);
    add(...others.map((o) => stem + o));
    if (/([b-df-hj-np-tv-z])\1$/.test(stem)) add(stem.slice(0, -1));
  };
  ending('ies', 'y', 'ie');
  ending('ves', 'f', 'fe');
  if (!w.endsWith('ss')) ending('s', '');
  if (/(?:s|x|z|ch|sh|o)es$/.test(w)) ending('es', '');
  ending('ied', 'y', 'ie');
  ending('ed', '', 'e');
  ending('ing', '', 'e');
  ending('ier', 'y');
  ending('iest', 'y');
  ending('er', '', 'e');
  ending('est', '', 'e');
  ending('ily', 'y');
  ending('ly', '');
  return [...new Set(forms)];
}
