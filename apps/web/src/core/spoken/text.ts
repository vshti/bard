/** The text of an audiobook, for the screens: what is said when, where something is said, and its chapters. */
import type { Sentence } from '../reading/narration';
import type { TextPlace } from '../reading/units';
import type { BookChapter } from '../types';
import type { Transcript } from './record';

/** What a player that shows words needs to know. A narrated ebook has it too. */
export interface Lines {
  at(file: number, ms: number): Sentence | null;
  sentence(index: number): Sentence | null;
  /** Where it begins in the book. */
  bookMsOf(s: Sentence): number;
}

export interface SpokenHit {
  /** Of the sentence that it begins in. */
  sentence: Sentence;
  bookMs: number;
  before: string;
  match: string;
  after: string;
}

export const MOST_FOUND = 200;
const AROUND = 60;

interface Chapter {
  title: string;
  /** Their sentences, from this one to before that one. */
  from: number;
  to: number;
  units: number;
}

export class SpokenText implements Lines {
  readonly count: number;
  readonly chapters: Chapter[];
  private readonly words: string[] = [];
  private readonly rows: Sentence[] = [];
  /** By file of the book: its first sentence, and how far it was heard. */
  private readonly files: Array<{ first: number; count: number; toMs: number; startMs: number }>;
  private folded: { text: string; lineAt: number[] } | null = null;

  /** `parts`: the book's own, all of them. `t` has only those that are begun. */
  constructor(t: Transcript, parts: Array<{ fileId: string; durationMs: number }>, chapters: BookChapter[]) {
    let startMs = 0;
    this.files = parts.map(({ fileId, durationMs }, file) => {
      const part = t.parts.find((p) => p.fileId === fileId);
      const first = this.words.length;
      for (const [beginMs, endMs, text] of part?.lines ?? []) {
        this.rows.push({ index: this.words.length, file, beginMs, endMs, units: text.length, place: { chapter: 0, unit: 0 } });
        this.words.push(text);
      }
      const it = { first, count: this.words.length - first, toMs: part?.whole ? Infinity : (part?.toMs ?? 0), startMs };
      startMs += durationMs;
      return it;
    });
    this.count = this.words.length;
    this.chapters = (chapters.length ? chapters : [{ title: '', startMs: 0 }]).map(({ title }) => ({ title, from: 0, to: 0, units: 0 }));
    let chapter = 0;
    let unit = 0;
    for (const s of this.rows) {
      // A chapter often begins in the last breath before its first words.
      while (chapter + 1 < chapters.length && (this.bookMsOf(s) + this.bookEndOf(s)) / 2 >= chapters[chapter + 1]!.startMs) {
        this.chapters[chapter]!.to = s.index;
        this.chapters[++chapter]!.from = s.index;
        unit = 0;
      }
      s.place = { chapter, unit };
      unit += s.units;
      this.chapters[chapter]!.units = unit;
    }
    for (let i = chapter; i < this.chapters.length; i++) {
      if (i > chapter) this.chapters[i]!.from = this.count;
      this.chapters[i]!.to = this.count;
    }
  }

  sentence(index: number): Sentence | null {
    return this.rows[index] ?? null;
  }
  wordsOf(sentences: Sentence[]): string[] {
    return sentences.map((s) => this.words[s.index] ?? '');
  }

  /** How far somebody has listened to a file. Null: to its end. */
  heardTo(file: number): number | null {
    const toMs = this.files[file]?.toMs ?? 0;
    return toMs === Infinity ? null : toMs;
  }

  /** What is said then, else what was said last. Null where nobody has listened yet. */
  at(file: number, ms: number): Sentence | null {
    const f = this.files[file];
    if (!f?.count || ms > f.toMs) return null;
    let low = f.first;
    let high = f.first + f.count;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.rows[mid]!.beginMs <= ms) low = mid + 1;
      else high = mid;
    }
    return this.rows[Math.max(f.first, low - 1)]!;
  }

  bookMsOf(s: Sentence): number {
    return this.files[s.file]!.startMs + s.beginMs;
  }
  private bookEndOf(s: Sentence): number {
    return this.files[s.file]!.startMs + s.endMs;
  }

  /** The end of what was said before this moment: a recap goes up to there. */
  placeAt(bookMs: number): TextPlace {
    let last: Sentence | null = null;
    for (const s of this.rows) {
      if (this.bookMsOf(s) >= bookMs) break;
      last = s;
    }
    return last ? { chapter: last.place.chapter, unit: last.place.unit + last.units } : { chapter: 0, unit: 0 };
  }
  /** How much was said before a place, in characters. */
  unitsBefore({ chapter, unit }: TextPlace): number {
    return this.chapters.slice(0, chapter).reduce((sum, c) => sum + c.units, unit);
  }

  /** One paragraph for each sentence, so that a character here is one there. */
  html(chapter: number): string {
    const { from, to } = this.chapters[chapter]!;
    const safe = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    return `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>-</title></head><body>${this.words.slice(from, to).map((w) => `<p>${safe(w)}</p>`).join('')}</body></html>`;
  }

  /** What is searched: letters and digits alone, as nobody types the commas. A match can go across sentences. */
  search(query: string): SpokenHit[] {
    const wanted = plain(query).trim();
    if (!wanted) return [];
    if (!this.folded) {
      const lineAt: number[] = [];
      let text = ' ';
      for (const words of this.words) {
        lineAt.push(text.length);
        const its = plain(words).trim();
        if (its) text += `${its} `;
      }
      this.folded = { text, lineAt };
    }
    const { text, lineAt } = this.folded;
    const hits: SpokenHit[] = [];
    let line = 0;
    // Words are found by how they begin, not in the middle of others.
    for (let at = text.indexOf(` ${wanted}`); at >= 0 && hits.length < MOST_FOUND; at = text.indexOf(` ${wanted}`, at + wanted.length)) {
      while (line + 1 < lineAt.length && lineAt[line + 1]! <= at + 1) line++;
      hits.push(this.hitIn(this.rows[line]!, at + 1 - lineAt[line]!, wanted.length));
    }
    return hits;
  }

  /** `at` and `length` count as `plain` does. */
  private hitIn(sentence: Sentence, at: number, length: number): SpokenHit {
    const words = this.words[sentence.index]!;
    const from = spotIn(words, at);
    const to = spotIn(words, at + length - 1) + 1;
    const start = from > AROUND ? words.indexOf(' ', from - AROUND) + 1 : 0;
    const cut = words.length - to > AROUND ? words.lastIndexOf(' ', to + AROUND) : words.length;
    return {
      sentence,
      bookMs: this.bookMsOf(sentence),
      before: `${start > 0 ? '…' : ''}${words.slice(start, from)}`,
      match: words.slice(from, to),
      after: `${words.slice(to, Math.max(to, cut))}${cut < words.length ? '…' : ''}`,
    };
  }
}

/** Small letters without their marks, and one space for all between them. */
function plain(text: string): string {
  return text.normalize('NFD').replace(/[\p{M}'’]/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
}

/** Which character of the text the one at `at` in its plain form came from. */
function spotIn(text: string, at: number): number {
  let count = 0;
  let open = false;
  for (let i = 0; i < text.length; i++) {
    const its = text[i]!.normalize('NFD').replace(/[\p{M}'’]/gu, '').toLowerCase();
    for (const char of its) {
      if (/[\p{L}\p{N}]/u.test(char)) {
        if (open && count > 0 && count++ === at) return i;
        open = false;
        if (count++ === at) return i;
      } else open = true;
    }
  }
  return text.length - 1;
}
