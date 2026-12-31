/**
 * Plan 8: the text of a book up to a sentence, as one string, and what is found in it. All of it goes by what stands
 * before: nothing here may come out another way because of what the reader hasn't reached.
 */

/** Characters of the text, `to` not included. */
export interface Piece {
  from: number;
  to: number;
}

const BORDER = '\n';

/** What `Intl.Segmenter` takes for the end of a sentence, and isn't: "Mr." and an initial. */
const NO_END = /(?:^|[^\p{L}])(?:Mr|Mrs|Ms|Mx|Dr|Prof|St|Capt|Col|Gen|Lt|Sgt|Maj|Rev|Hon|Messrs|Mme|Mlle|Fr|Hr|\p{Lu})\.\s*$/u;
/** Spoken words that ask or shout, before who said them. */
const SPOKEN = /[?!…]["”’'»]\s*$/;
const SAID_BY = 60;

/** The sentence that the character at `at` belongs to, within its paragraph. */
export function sentenceIn(text: string, at: number, language: string): Piece {
  const from = text.lastIndexOf(BORDER, at - 1) + 1;
  const end = text.indexOf(BORDER, at);
  const paragraph = text.slice(from, end < 0 ? text.length : end);
  let found: Piece = { from, to: from + paragraph.length };
  let before = '';
  for (const { index, segment } of segmenter(language)?.segment(paragraph) ?? []) {
    const goesOn = NO_END.test(before) || (SPOKEN.test(before) && segment.trim().length <= SAID_BY && !/["“«]/.test(segment));
    if (from + index > at && !goesOn) break;
    found = { from: before && goesOn ? found.from : from + index, to: from + index + segment.length };
    before = segment;
  }
  while (found.to > found.from + 1 && /\s/.test(text[found.to - 1]!)) found.to--;
  return found;
}

function segmenter(language: string): Intl.Segmenter | null {
  if (typeof Intl.Segmenter !== 'function') return null;
  try {
    return new Intl.Segmenter(language || 'en', { granularity: 'sentence' });
  } catch {
    return new Intl.Segmenter('en', { granularity: 'sentence' }); // the book names no language that there is
  }
}

/** Less than this is a title page or the like: it goes along with what follows. */
export const SHORTEST = 1500;
const LONGEST = 60_000;

/**
 * The text in pieces of which each gets a note once it was read to its end: chapters as a rule, several short ones
 * together, and a very long one in parts. `starts`: where each chapter begins; the last one may end anywhere.
 */
export function stretchesOf(text: string, starts: number[], isLastWhole = false): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  const cutLong = (end: number): void => {
    while (end - from > LONGEST) {
      const border = text.indexOf(BORDER, from + LONGEST / 2);
      const to = border < 0 || border >= from + LONGEST ? from + LONGEST : border + 1;
      pieces.push({ from, to });
      from = to;
    }
  };
  for (const end of starts.slice(1)) {
    cutLong(end);
    if (end - from < SHORTEST) continue;
    pieces.push({ from, to: end });
    from = end;
  }
  cutLong(text.length);
  if (isLastWhole && text.length - from >= SHORTEST) pieces.push({ from, to: text.length });
  return pieces;
}

const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}\u00ad]*(?:['’-][\p{L}\p{M}\p{N}\u00ad]+)*/gu;

interface Word {
  /** Without case, accents and a possessive's end. */
  plain: string;
  isCapital: boolean;
  /** Within a sentence, so that a capital says something. */
  isInside: boolean;
  at: number;
}

export function plainWord(word: string): string {
  let plain = word.toLowerCase().replace(/’/g, "'").replace(/\u00ad/g, '');
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7f]/.test(plain)) plain = plain.normalize('NFD').replace(/\p{M}/gu, '');
  return plain.replace(/'s$|s'$/, (end) => (end === "s'" ? 's' : ''));
}

export function* wordsOf(text: string): Generator<Word> {
  let last = -1;
  for (const m of text.matchAll(WORD)) {
    const first = m[0][0]!;
    yield { plain: plainWord(m[0]), isCapital: first !== first.toLowerCase(), isInside: last >= 0 && /^[ ,;]+$/.test(text.slice(last, m.index)), at: m.index };
    last = m.index + m[0].length;
  }
}

/** In German every noun has a capital; behind one of these it is no name. */
const GERMAN_LEADS = new Set('der die das den dem des ein eine einen einem einer eines kein keine keinen im am zum zur vom beim ins ans mein meine dein deine sein seine seinen seinem seiner ihr ihre ihren ihrem ihrer unser unsere dieser diese dieses diesen diesem jeder jede jedes'.split(' '));

/** Every word there is, and which of them are names: with a capital within a sentence, and never without one. */
export class Words {
  private readonly all = new Map<string, { small: number; inside: number }>();
  private readonly isGerman: boolean;

  constructor(text = '', language = '') {
    this.isGerman = /^de\b/i.test(language);
    this.add(text);
  }
  /** `text` begins and ends with whole sentences. */
  add(text: string): void {
    let before = '';
    for (const { plain, isCapital, isInside } of wordsOf(text)) {
      let word = this.all.get(plain);
      if (!word) this.all.set(plain, (word = { small: 0, inside: 0 }));
      if (!isCapital || (this.isGerman && isInside && GERMAN_LEADS.has(before))) word.small++;
      else if (isInside) word.inside++;
      before = plain;
    }
  }
  has(plain: string): boolean {
    return this.all.has(plain);
  }
  /** Or one that sounds about like it: whoever writes by ear spells a name in more than one way. */
  hasLike(plain: string): boolean {
    const most = plain.length > 5 ? 2 : 1;
    return this.has(plain) || (plain.length > 3 && [...this.all.keys()].some((word) => isNear(word, plain, most)));
  }
  isName(plain: string): boolean {
    const word = this.all.get(plain);
    return !!word && word.inside > 0 && word.small === 0 && !/^i(?:$|')/.test(plain);
  }
}

/** Whether so many letters changed, added or left out make one of the other. */
function isNear(a: string, b: string, most: number): boolean {
  if (Math.abs(a.length - b.length) > most) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    if (Math.min(...next) > most) return false;
    row = next;
  }
  return row[b.length]! <= most;
}

/** Words with a capital in an answer that the reader hasn't met. They can be names, or just words. */
export function unmet(answer: string, met: Words): string[] {
  const found = new Set<string>();
  for (const { plain, isCapital } of wordsOf(answer)) if (isCapital && !met.has(plain)) found.add(plain);
  return [...found];
}
