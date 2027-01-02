/**
 * Ties an audiobook to the ebook of the same story: every sentence of the text gets its time in the sound, from what was
 * heard in the audiobook. The result is the same table as that of an ebook with a voice inside.
 */
import { contentsOf, ENDS, MOST_UNITS, SHORT, type Row } from '../reading/narration';
import type { Chapter, TextPlace } from '../reading/units';
import { asBook, bareOf, matched } from '../spoken/mend';
import type { Line } from '../spoken/record';

/** A chapter as `plainText` gives it. */
export interface ChapterText {
  text: string;
  /** Of each of its characters. */
  units: number[];
}

export interface Recording {
  /** What it is called in the table. */
  path: string;
  durationMs: number;
  lines: Line[];
}

export interface Aligned {
  rows: Row[];
  contents: Array<{ title: string; sentence: number }>;
  /** So many of the words that were heard are in the book, 0 to 1. */
  fits: number;
}

/** In another book, or another language, hardly any of the words stand in the same order. */
export const FITS = 0.35;
/** So much of a sentence has to have been heard. */
const HEARD = 0.4;
/** The voice begins a little before its first word is surely heard. */
const LEAD_MS = 120;
/** After the last words of a sentence. A longer silence, or words that aren't in the book, belong to none. */
const MOST_PAUSE_MS = 3_000;
/** What wasn't understood was still said if there is so much of the time for it that it needs. */
const ROOM = 0.45;
/** A letter, where nothing tells the pace of this voice. */
const LETTER_MS = 65;
const LEAST_MS = 200;

interface Piece {
  chapter: number;
  /** In units. */
  from: number;
  to: number;
  /** Its words in the whole book. */
  first: number;
  end: number;
  letters: number;
}

/** The sentences of a chapter, as places in its text. */
export function sentencesIn(text: string): Array<[from: number, to: number]> {
  const out: Array<[number, number]> = [];
  for (const block of text.matchAll(/[^\n]+/g)) {
    let from = block.index;
    const end = from + block[0].length;
    for (const { index } of block[0].matchAll(/ /g)) {
      const at = block.index + index;
      const said = text.slice(from, at);
      if ((ENDS.test(said) && !SHORT.test(said)) || said.length >= MOST_UNITS) {
        out.push([from, at]);
        from = at + 1;
      }
    }
    if (from < end) out.push([from, end]);
  }
  return out;
}

/** With where each begins: a dash between two words is where one ends. */
function* wordsAt(text: string, from: number, to: number): Generator<string> {
  for (const run of text.slice(from, to).split(/\s+/))
    for (const word of run.replace(/([—–]+|\.\.\.|…)(?=[\p{L}\p{N}])/gu, '$1 ').split(' ')) if (bareOf(word)) yield word;
}

/** Every word that was heard, with its file, and a time that is guessed by its letters within its line. */
function heardIn(recordings: Recording[]): { words: string[]; file: number[]; begin: number[]; end: number[] } {
  const words: string[] = [];
  const file: number[] = [];
  const begin: number[] = [];
  const end: number[] = [];
  recordings.forEach(({ lines }, f) => {
    for (const [from, to, text] of lines) {
      const own = [...wordsAt(text, 0, text.length)];
      const all = own.reduce((sum, w) => sum + w.length + 1, 0);
      let before = 0;
      for (const word of own) {
        words.push(bareOf(word));
        file.push(f);
        begin.push(from + ((to - from) * before) / all);
        before += word.length + 1;
        end.push(from + ((to - from) * before) / all);
      }
    }
  });
  return { words, file, begin, end };
}

/** What was heard of a sentence. */
interface Said {
  file: number;
  begin: number;
  end: number;
}

/** Null: it is another book. */
export function align(chapters: Chapter[], texts: Array<ChapterText | null>, recordings: Recording[], toc: Array<{ title: string; place: TextPlace }>): Aligned | null {
  const words: string[] = [];
  const pieces: Piece[] = [];
  texts.forEach((chapter, c) => {
    if (!chapter || !chapters[c]?.units) return;
    for (const [from, to] of sentencesIn(chapter.text)) {
      const first = words.length;
      for (const word of wordsAt(chapter.text, from, to)) words.push(word);
      if (words.length > first) pieces.push({ chapter: c, from: chapter.units[from]!, to: chapter.units[to - 1]! + 1, first, end: words.length, letters: to - from });
    }
  });
  const heard = heardIn(recordings);
  if (!words.length || !heard.words.length) return null;
  const at = matched(heard.words, asBook(words));
  /** For each word of the book, the one that was heard. */
  const by = new Int32Array(words.length).fill(-1);
  let count = 0;
  at.forEach((j, i) => {
    if (j < 0) return;
    by[j] = i;
    count++;
  });
  const fits = count / heard.words.length;
  if (fits < FITS) return null;

  const said = saidOf(pieces, by, heard);
  fill(pieces, said, recordings);

  const rows: Row[] = [];
  pieces.forEach(({ chapter, from, to }, p) => {
    const s = said[p];
    if (!s) return;
    const row = rows.at(-1);
    const audio = recordings[s.file]!.path;
    const begin = Math.max(0, Math.round(s.begin));
    if (row?.audio === audio) {
      // Looked up by their times: each begins after the one before.
      if (begin <= row.begin) return;
      if (row.end > begin || begin - row.end <= MOST_PAUSE_MS) row.end = begin;
    }
    rows.push({ chapter, from, to, audio, begin, end: Math.max(begin + 1, Math.round(s.end)) });
  });
  return rows.length ? { rows, contents: contentsOf(toc, rows), fits } : null;
}

/** When each sentence was said, of those that surely were. */
function saidOf(pieces: Piece[], by: Int32Array, heard: ReturnType<typeof heardIn>): Array<Said | null> {
  /** The last word that was heard of a sentence before. */
  let last = -1;
  return pieces.map(({ first, end }) => {
    let [a, b, n, rows] = [-1, -1, 0, 0];
    for (let w = first; w < end; w++) {
      if (by[w]! < 0) continue;
      if (a < 0) a = w;
      if (b === w - 1 && by[b] === by[w]! - 1) rows++;
      b = w;
      n++;
    }
    const size = end - first;
    // A few small words of a longer one stand in the same order by chance.
    if (a < 0 || n < size * HEARD || (size > 2 && !rows)) return null;
    // What was misheard before its first sure word, and after its last one, belongs to it.
    const begin = Math.max(last + 1, by[a]! - (a - first));
    const file = heard.file[begin]!;
    let stop = Math.min(heard.words.length - 1, by[b]! + (end - 1 - b));
    const next = by.subarray(end, end + 40).find((i) => i >= 0);
    if (next !== undefined) stop = Math.max(by[b]!, Math.min(stop, next - 1));
    while (stop > begin && heard.file[stop] !== file) stop--;
    last = by[b]!;
    return { file, begin: heard.begin[begin]! - LEAD_MS, end: heard.end[stop]! };
  });
}

/** Sentences that weren't understood, between two that were, if there is time for them. */
function fill(pieces: Piece[], said: Array<Said | null>, recordings: Recording[]): void {
  const sure = said.flatMap((s, p) => (s && s.end > s.begin ? [(s.end - s.begin) / pieces[p]!.letters] : [])).sort((a, b) => a - b);
  const pace = sure[sure.length >> 1] ?? LETTER_MS;
  for (let p = 0; p < pieces.length; p++) {
    if (said[p]) continue;
    let q = p;
    while (q < pieces.length && !said[q]) q++;
    const [before, after] = [said[p - 1], said[q]];
    // Before the first and after the last one is what nobody says: a title page, thanks.
    if (before && after) {
      const place = (from: number, to: number, file: number, begin: number, end: number): boolean => {
        const letters = pieces.slice(from, to).reduce((sum, x) => sum + x.letters, 0);
        const need = letters * pace;
        if (end - begin < need * ROOM || end - begin < LEAST_MS * (to - from)) return false;
        // No longer than it takes: what is left over was said and isn't in the book.
        const each = Math.min(end - begin, need * 1.5) / letters;
        let t = begin;
        for (let k = from; k < to; k++) {
          said[k] = { file, begin: t, end: t + each * pieces[k]!.letters };
          t = said[k]!.end;
        }
        return true;
      };
      if (before.file === after.file) place(p, q, before.file, before.end, after.begin);
      else if (after.file === before.file + 1) {
        // A heading at the start of a file, or the last words of the one before.
        place(p, q, after.file, 0, after.begin) || place(p, q, before.file, before.end, recordings[before.file]!.durationMs);
      }
    }
    p = q;
  }
}
