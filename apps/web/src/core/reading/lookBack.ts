/**
 * "Who is this?" (plan 6.3): the sentences in which a name came up before, only up to where the reader has read.
 * Nothing but the book is asked, and nothing leaves the device.
 */
import { BORDER, chapterBody, idle, plainText, type PlainText } from './bookText';
import { NotOnDeviceError, type EbookFiles } from './ebookFiles';
import type { Chapter, TextPlace } from './units';

export interface Mention {
  place: TextPlace;
  /** How far the name goes. */
  units: number;
  before: string;
  name: string;
  after: string;
}
export interface Asked {
  word: string;
  /** Where it was held. */
  held: TextPlace;
  /** No name from here on is told. */
  until: TextPlace;
  /** Nothing from here on is shown, also when its sentence goes on. */
  end: TextPlace;
}
/** `isName`: once it is clear. Before that, and when it is none, there are no mentions. */
export type Step = { isName: boolean } | { chapter: number; mentions: Mention[] } | { chapter: number; notHere: true };

const LONGEST = 240;
/** A term or a person in a list, that the next block tells about. */
const SHORT_BLOCK = 60;
/** So often at the start of a sentence and never written small: no other word is like that. */
const STARTS = 3;

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{M}\p{N}\u00ad]/u.test(c);
const upper = (s: string): boolean => /^\p{Lu}/u.test(s);

/** Without what an owner adds: Marit's, James'. */
const bare = (word: string): string => word.normalize('NFC').replace(/['’](?:s|S)?$/, '');

/** The ways the name can be written, or none when the word can't be one. */
function formsOf(word: string): string[] {
  const name = bare(word);
  if (!upper(name) || [...name].length < 2 || /^I['’]\p{Ll}/u.test(name)) return []; // I'm, I'll
  // In a line of capitals nobody can see which ones it has.
  const isLoud = name === name.toUpperCase() && [...name].length > 3;
  return isLoud ? [name.replace(/\p{L}+/gu, (w) => w[0]! + w.slice(1).toLowerCase()), name] : [name];
}

/** As it can stand in a text: with soft hyphens, any apostrophe or hyphen, and accents as signs of their own. */
function pattern(forms: string[]): RegExp {
  const one = (s: string): string =>
    [...s].map((c) => (/['’]/.test(c) ? "['’]" : /[-‐‑]/.test(c) ? '[-‐‑]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('\u00ad?');
  return new RegExp([...new Set(forms.flatMap((f) => [f, f.normalize('NFD')]))].map(one).join('|'), 'g');
}

function* wholeWords(text: string, find: RegExp): Generator<[from: number, to: number]> {
  for (const m of text.matchAll(find)) {
    const to = m.index + m[0].length;
    if (!isWordChar(text[m.index - 1]) && !isWordChar(text[to])) yield [m.index, to];
  }
}

/** Short words with a point after them that end no sentence, and single letters. */
const ABBREVIATION = /(?:^|[^\p{L}])(?:(?!I)\p{Lu}|Mr|Mrs|Ms|Mx|Dr|St|Ste|Sr|Jr|Prof|Capt|Cpt|Col|Gen|Lt|Sgt|Rev|Hon|Fr|Mme|Mlle|vs)\.$/u;
const isAbbreviated = (before: string): boolean => ABBREVIATION.test(before.slice(-8));

/** A capital here is only the one that every sentence begins with. */
function beginsSentence(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - 24), at);
  const rest = before.replace(/[\s"'“”‘’«»„‹›([\-‐‑–—*_]+$/, '');
  const between = before.slice(rest.length);
  if (!rest || between.includes(BORDER) || /["“”‘«»„‹›([–—]|(?:^|\s)'$/.test(between)) return true;
  return /[.!?…:]$/.test(rest) && !isAbbreviated(rest);
}

const END = /[.!?…]+["'”’»›)\]]*\s+(?=["'“‘«‹„([¿¡–—]*[\p{Lu}\p{N}])/gu;

/**
 * The sentence around a word, within its block. In a list, of people for one, a name stands in a block of its own
 * before what is said about it: these belong together.
 */
function sentenceAround({ text, headings }: PlainText, from: number, to: number): [number, number] {
  const isTerm = (a: number, b: number): boolean =>
    b > a && b - a <= SHORT_BLOCK && !/[.!?…:,;]["'”’»)]*$/.test(text.slice(a, b).trimEnd()) && !headings.some(([x, y]) => a >= x && a < y);
  const start = text.lastIndexOf(BORDER, from - 1) + 1;
  const border = text.indexOf(BORDER, to);
  let end = border < 0 ? text.length : border;
  if (border >= 0 && isTerm(start, end)) {
    const next = text.indexOf(BORDER, border + 1);
    return [start, next < 0 ? text.length : next];
  }
  let begin = start;
  for (const m of text.slice(start, end).matchAll(END)) {
    const after = start + m.index + m[0].length;
    if (isAbbreviated(text.slice(start, start + m.index + 1))) continue;
    if (after <= from) begin = after;
    else {
      end = after;
      break;
    }
  }
  if (begin === start && start > 1) {
    const before = text.lastIndexOf(BORDER, start - 2) + 1;
    if (isTerm(before, start - 1)) begin = before;
  }
  return [begin, end];
}

/** A place in this chapter as a unit. */
const unitIn = (chapter: number, p: TextPlace): number => (chapter < p.chapter ? Infinity : chapter === p.chapter ? p.unit : -1);

const shown = (s: string): string => s.replaceAll(BORDER, ': ').replaceAll('\u00ad', '');

function mentionAt({ text, units }: PlainText, chapter: number, from: number, to: number, [begin, end]: [number, number], stop: number): Mention {
  let before = shown(text.slice(begin, from)).trimStart();
  let shownTo = to;
  while (shownTo < end && units[shownTo]! < stop) shownTo++;
  let after = shown(text.slice(to, shownTo)).trimEnd();
  if (shownTo < end && text.slice(shownTo, end).trim()) after = `${after.replace(/[:\s]+$/, '')}…`;
  const name = shown(text.slice(from, to));
  const room = LONGEST - name.length;
  if (before.length + after.length > room) {
    const left = Math.min(before.length, Math.max(room / 2, room - after.length));
    if (left < before.length) before = `…${before.slice(-left).replace(/^\S*\s/, '')}`;
    const right = room - Math.min(left, before.length);
    if (right < after.length) after = `${after.slice(0, right).replace(/\s\S*$/, '')}…`;
  }
  return { place: { chapter, unit: units[from]! }, units: units[to - 1]! - units[from]! + 1, before, name, after };
}

/**
 * First the chapter in which it was held, as that mostly tells whether it is a name; then from the start of the book
 * on. The mentions come in the order of the book.
 */
export async function* lookBack(files: EbookFiles, chapters: Chapter[], { word, held, until, end }: Asked, signal: AbortSignal): AsyncGenerator<Step> {
  const forms = formsOf(word);
  if (!forms.length) return yield { isName: false };
  const name = pattern(forms);
  const small = pattern(forms.map((f) => f.toLowerCase()));
  let isName = false;
  let inside = 0;
  let starts = 0;
  let lower = 0;

  /** What a chapter tells, up to where may be told. */
  const read = (plain: PlainText, chapter: number): Mention[] => {
    const { text, units, headings } = plain;
    const isHere = chapter === held.chapter;
    const limit = unitIn(chapter, until);
    const mentions: Mention[] = [];
    let last = -1;
    for (const [from, to] of wholeWords(text, name)) {
      const unit = units[from]!;
      const isHeld = isHere && held.unit >= unit && held.unit <= units[to - 1]!;
      if (!isHeld && unit >= limit) continue;
      if (headings.some(([a, b]) => from >= a && from < b)) continue;
      const isLoud = text.slice(from, to) === text.slice(from, to).toUpperCase() && to - from > 3;
      if (isLoud || beginsSentence(text, from)) starts++;
      else if (isHeld) isName = true;
      else inside++;
      if (isHeld) continue;
      const around = sentenceAround(plain, from, to);
      if (around[0] === last) continue; // the same sentence
      last = around[0];
      mentions.push(mentionAt(plain, chapter, from, to, around, unitIn(chapter, end)));
    }
    if (!isName) for (const [from] of wholeWords(text, small)) if (units[from]! < limit) lower++;
    return mentions;
  };
  const load = async (chapter: number): Promise<PlainText | null | 'not here'> => {
    try {
      return plainText(await chapterBody(files, chapters[chapter]!.path));
    } catch (err) {
      return err instanceof NotOnDeviceError ? 'not here' : null; // the others can still be read
    }
  };

  let told = false;
  let kept: Step[] = [];
  /** They wait until it is clear that it is a name. */
  function* tell(step: Step | null, isEnd = false): Generator<Step> {
    if (step) kept.push(step);
    if (!isName && inside > 0 && inside >= lower) isName = true;
    if (!isName && isEnd && !lower && starts >= STARTS) isName = true;
    if (!isName) return;
    if (!told) yield { isName: (told = true) };
    yield* kept;
    kept = [];
  }

  const own = await load(held.chapter);
  if (signal.aborted) return;
  const ownMentions = own && own !== 'not here' ? read(own, held.chapter) : [];
  yield* tell(null);
  if (!isName && lower > inside) return yield { isName: false };
  for (let chapter = 0; chapter <= until.chapter && chapter < chapters.length; chapter++) {
    if (chapter === held.chapter) {
      if (ownMentions.length) yield* tell({ chapter, mentions: ownMentions });
      continue;
    }
    if (!chapters[chapter]!.units) continue; // notes, which stand outside the order
    await idle();
    if (signal.aborted) return;
    const plain = await load(chapter);
    if (signal.aborted) return;
    if (plain === 'not here') yield* tell({ chapter, notHere: true });
    else if (plain) {
      const mentions = read(plain, chapter);
      yield* tell(mentions.length ? { chapter, mentions } : null);
    }
  }
  yield* tell(null, true);
  if (!isName) yield { isName: false };
}
