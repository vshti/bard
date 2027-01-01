/**
 * Finds the chapters of an audiobook in what is said in it: "Chapter Twelve. The Bridge." after a pause. With the contents of
 * its ebook the names come from there, also where the narrator says none. Pure functions.
 */
import { bareWords, bookWords, matched } from './mend';
import type { Line, Transcript } from './record';

/** By file: when a chapter begins in it, and its name. In the order of the time. */
export type FoundFiles = Record<string, Array<[ms: number, title: string]>>;

/** An ebook's text, and where its contents lead to in it. */
export interface EbookContents {
  text: string;
  /** `at`: the character. */
  chapters: Array<{ title: string; at: number }>;
}

interface Said {
  file: number;
  beginMs: number;
  endMs: number;
  text: string;
  /** Silence, or music; endless at either end of a file. */
  before: number;
  after: number;
}

type Kind = 'chapter' | 'part' | 'other';
interface Heading {
  line: number;
  kind: Kind;
  n: number | null;
  /** "Chapter 12", "Prologue". */
  name: string;
  /** What follows in the same line. */
  rest: string;
  /** Only a number: it needs more to be believed. */
  isBare?: true;
}

/** `Line` counts the end of a word generously, so a pause is longer than this. */
const PAUSE_MS = 300;
const MOST_TITLE_WORDS = 9;
/** A part and its first chapter, or an opening of a few words, are one place to jump to. */
const TOGETHER_MS = 25_000;
/** What comes before the first chapter gets a name of its own only if it is this long. */
const OPENING_MS = 20_000;
const LEAST_CHAPTERS = 2;
/** Numbers alone are also counted, shouted and called. */
const LEAST_BARE = 4;

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };

/** The number that a text begins with, in digits, Roman or English words, and how many characters it takes. */
export function numberAt(text: string): { n: number; length: number } | null {
  const digits = /^\d{1,3}(?![\d\p{L}]|[.,:]\d)/u.exec(text);
  if (digits) return { n: Number(digits[0]), length: digits[0].length };
  const roman = /^(?=[IVXLC])(C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})(?![\p{L}'’])/u.exec(text);
  if (roman?.[0]) {
    const of: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
    const n = [...roman[0]].reduce((sum, c, i, all) => sum + (of[c]! < (of[all[i + 1] ?? ''] ?? 0) ? -of[c]! : of[c]!), 0);
    return { n, length: roman[0].length };
  }
  let n = 0;
  let length = 0;
  let last = Infinity;
  let end = 0;
  for (const m of text.matchAll(/([\p{L}]+)([\s-]*)/gu)) {
    if (m.index !== end) break;
    end += m[0].length;
    const word = m[1]!.toLowerCase();
    const [one, ten] = [ONES.indexOf(word), TENS.indexOf(word)];
    if (word === 'hundred' && n > 0 && n < 10) (n *= 100), (last = 100);
    else if (word === 'and' && last === 100 && /^(\p{L}+)/u.test(text.slice(m.index + m[0].length))) {
      const next = /^\p{L}+/u.exec(text.slice(m.index + m[0].length))![0].toLowerCase();
      if (!ONES.includes(next) && !TENS.includes(next)) break;
      continue;
    } else if (one >= 0 && ((last === Infinity && n === 0) || last === 100 || (last === 10 && one > 0 && one < 10))) (n += one), (last = 1);
    else if (ten > 1 && (last === Infinity || last === 100)) (n += ten * 10), (last = 10);
    else break;
    length = m.index + m[1]!.length;
  }
  return length ? { n, length } : null;
}

const NUMBERED: Array<[RegExp, Kind]> = [
  [/^(chapter|kapitel|chapitre|cap[ií]tulo|capitolo|hoofdstuk)\s+/iu, 'chapter'],
  [/^(part|book|volume|act|teil|partie|parte|deel)\s+/iu, 'part'],
];
const ALONE = /^(prologue|epilogue|prelude|postlude|interlude|introduction|foreword|preface|afterword|acknowledge?ments|author['’]s note|a note from the author|prolog|epilog|vorwort|nachwort|einleitung|pr[oó]logo|ep[ií]logo|[eé]pilogue)(?![\p{L}'’])/iu;
/** What may stand between a heading and its name. */
const SPLIT = /^\s*[.:,;!–—-]+\s*/u;
const BIG = /^["'“‘¿¡]*[\p{Lu}\p{N}]/u;
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

function headingIn(text: string, line: number): Heading | null {
  const clean = text.replace(/^["'“‘\s]+/u, '');
  /** A heading ends there, or its name follows; in a sentence small words do: "Chapter five was the best." */
  const restOf = (after: string): string | null => {
    const split = SPLIT.exec(after);
    const rest = after.slice(split?.[0].length ?? 0).trim();
    return !rest || split || BIG.test(rest) ? rest : null;
  };
  for (const [word, kind] of NUMBERED) {
    const m = word.exec(clean);
    const number = m && numberAt(clean.slice(m[0].length));
    if (!m || !number) continue;
    const rest = restOf(clean.slice(m[0].length + number.length));
    return rest === null ? null : { line, kind, n: number.n, name: `${capital(m[1]!)} ${number.n}`, rest };
  }
  const nth = /^(?:the )?(\p{L}+) (chapter|part|book)(?![\p{L}'’])/iu.exec(clean);
  const n = nth && ORDINALS[nth[1]!.toLowerCase()];
  if (nth && n) {
    const rest = restOf(clean.slice(nth[0].length));
    return rest === null ? null : { line, kind: nth[2]!.toLowerCase() === 'chapter' ? 'chapter' : 'part', n, name: `${capital(nth[2]!)} ${n}`, rest };
  }
  const alone = ALONE.exec(clean);
  if (alone) {
    const rest = restOf(clean.slice(alone[0].length));
    // "Introduction, of course, was…": words that also begin a sentence have it to themselves.
    return rest === null || (rest && clean.split(/\s+/).length > MOST_TITLE_WORDS) ? null : { line, kind: 'other', n: null, name: capital(alone[1]!), rest };
  }
  const number = numberAt(clean);
  if (number && number.n > 0 && /^[\s.!:,]*$/.test(clean.slice(number.length))) return { line, kind: 'chapter', n: number.n, name: `Chapter ${number.n}`, rest: '', isBare: true };
  return null;
}

function saidIn(t: Transcript): Said[] {
  return t.parts.flatMap(({ lines }, file) =>
    lines.map(([beginMs, endMs, text]: Line, i) => ({
      file,
      beginMs,
      endMs,
      text,
      before: i ? beginMs - lines[i - 1]![1] : Infinity,
      after: i + 1 < lines.length ? lines[i + 1]![0] - endMs : Infinity,
    })),
  );
}

/** Of numbered ones the most that count up: what is out of line was only said. A part may begin at 1 again. */
function countingUp(all: Heading[]): Heading[] {
  const best = all.map(() => ({ score: 1, from: -1 }));
  const isAfresh = (from: number, to: number): boolean => all.slice(from + 1, to).some((h) => h.kind === 'part');
  const numbered = all.map((h, i) => (h.kind === 'chapter' ? i : -1)).filter((i) => i >= 0);
  numbered.forEach((i, at) => {
    for (const j of numbered.slice(0, at)) {
      const step = all[i]!.n! - all[j]!.n!;
      const gain = step === 1 ? 1 : step > 1 ? 1 / step : all[i]!.n === 1 && isAfresh(j, i) ? 1 : 0;
      if (gain && best[j]!.score + gain > best[i]!.score) best[i] = { score: best[j]!.score + gain, from: j };
    }
  });
  const kept = new Set<number>();
  let at = numbered.reduce((top, i) => (top < 0 || best[i]!.score > best[top]!.score ? i : top), -1);
  for (; at >= 0; at = best[at]!.from) kept.add(at);
  return all.filter((h, i) => h.kind !== 'chapter' || kept.has(i));
}

const tidy = (title: string): string => title.replace(/\s+/g, ' ').trim().replace(/^["'“‘]+|["'”’]+$/gu, '').replace(/(?<![.…])[.,:;]$/u, '').trim();
const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** The lines that are headings. */
function spokenHeadings(said: Said[]): Heading[] {
  const all = said.flatMap((s, i) => {
    const h = s.before >= PAUSE_MS ? headingIn(s.text, i) : null;
    return h && (!h.isBare || s.after >= PAUSE_MS) ? [h] : [];
  });
  const worded = countingUp(all.filter((h) => !h.isBare));
  if (worded.filter((h) => h.kind === 'chapter').length >= LEAST_CHAPTERS) return worded;
  const bare = countingUp(all.filter((h) => h.isBare || h.kind !== 'chapter'));
  const numbers = bare.filter((h) => h.isBare);
  const isCounted = numbers.some((h, i) => i > 0 && said[h.line]!.file === said[numbers[i - 1]!.line]!.file && said[h.line]!.beginMs - said[numbers[i - 1]!.line]!.beginMs < 60_000);
  return numbers.length >= LEAST_BARE && numbers[0]!.n! <= 2 && !isCounted ? bare : worded;
}

/** With the names that are said after them. */
function named(said: Said[], headings: Heading[]): Array<{ line: number; title: string }> {
  const isHeading = new Set(headings.map((h) => h.line));
  /** A short line alone between two pauses. */
  const nextOf = ({ line, rest }: Heading): string => {
    const next = said[line + 1];
    if (rest || !next || next.file !== said[line]!.file || isHeading.has(line + 1)) return '';
    return next.after >= PAUSE_MS && wordCount(next.text) <= MOST_TITLE_WORDS && !/["“”?!]/.test(next.text) ? tidy(next.text) : '';
  };
  const open = headings.filter((h) => !h.rest && h.kind === 'chapter');
  // A first sentence can be short too. Chapters have names in the whole book, or in none of it.
  const haveNames = open.length > 0 && open.filter((h) => nextOf(h)).length >= open.length * 0.7;
  return headings.map((h) => {
    // Without its punctuation the heading and the first sentence are one line.
    const rest = h.rest && wordCount(h.rest) <= MOST_TITLE_WORDS ? tidy(h.rest) : '';
    const title = rest || (haveNames ? nextOf(h) : '');
    return { line: h.line, title: title ? `${h.name}: ${title}` : h.name };
  });
}

/** Where the chapters of the ebook's contents are heard. */
function byEbook(said: Said[], headings: Heading[], { text, chapters }: EbookContents): Array<{ line: number; title: string }> {
  const heard: string[] = [];
  const lineOf: number[] = [];
  said.forEach((s, line) => bareWords(s.text).forEach((w) => (heard.push(w), lineOf.push(line))));
  const at = matched(heard, bookWords(text));
  const sorted = [...chapters].sort((a, b) => a.at - b.at);
  const found: Array<{ line: number; title: string }> = [];
  let words = 0;
  let from = 0;
  let i = 0;
  sorted.forEach(({ title, at: char }, k) => {
    words += bareWords(text.slice(from, char)).length;
    from = char;
    const length = bareWords(text.slice(char, sorted[k + 1]?.at ?? text.length)).length;
    while (i < at.length && at[i]! < words) i++;
    /** A few words in a row, near its beginning: one alone is found anywhere. */
    let first = i;
    while (first < at.length && at[first]! < words + Math.min(length, 80) && !(at[first]! >= 0 && at[first + 1] === at[first]! + 1 && at[first + 2] === at[first]! + 2)) first++;
    if (first >= at.length || at[first]! < 0 || at[first]! >= words + Math.min(length, 80)) return;
    let line = lineOf[first]!;
    // "Chapter One" may not stand in the ebook, and is where the chapter begins.
    const spoken = headings.filter((h) => h.line <= line && said[h.line]!.file === said[line]!.file && said[line]!.beginMs - said[h.line]!.beginMs < 60_000).at(-1);
    if (spoken) line = spoken.line;
    const number = numberAt(title.trim());
    const isNumber = number && tidy(title).length === number.length;
    found.push({ line, title: isNumber ? `Chapter ${number.n}` : tidy(title) });
  });
  return found.filter((f) => f.title);
}

/** Null: there are none to be found. `t`: whole, its parts in the order of the book. */
export function findChapters(t: Transcript, ebook: EbookContents | null = null): FoundFiles | null {
  const said = saidIn(t);
  const headings = spokenHeadings(said);
  const spoken = named(said, headings);
  const written = ebook && ebook.chapters.length >= LEAST_CHAPTERS ? byEbook(said, headings, ebook) : [];
  const list = written.length >= Math.max(LEAST_CHAPTERS, spoken.length * 0.6) ? written : spoken;
  const out: Array<{ file: number; ms: number; title: string }> = [];
  for (const { line, title } of list) {
    const { file, beginMs } = said[line]!;
    const last = out.at(-1);
    if (last && last.file === file && beginMs - last.ms < TOGETHER_MS) {
      if (last.title !== title) last.title = `${last.title} · ${title}`;
    } else out.push({ file, ms: beginMs, title });
  }
  if (out.length < LEAST_CHAPTERS) return null;
  // What comes before them has to be somewhere. A chapter begins with its file, not with its first word.
  const first = out[0]!;
  if (first.file > 0 || first.ms > OPENING_MS) out.unshift({ file: 0, ms: 0, title: 'Opening' });
  for (const c of out) if (said.find((s) => s.file === c.file)?.beginMs === c.ms || c.ms < 5_000) c.ms = 0;
  const files: FoundFiles = {};
  for (const { file, ms, title } of out) (files[t.parts[file]!.fileId] ??= []).push([ms, title]);
  return files;
}
