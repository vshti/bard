/**
 * The narration inside an EPUB, as one table (plan 4.3 Task 1): each sentence
 * with its place in the text and in the sound. Everything that ties the two
 * together goes by it: the marked words, "next sentence", the switch, and
 * places that were heard on one device and read on another.
 */
import { decodedPath, parseSmil, type Clip } from '../epub/smil';
import { BadZipError, type Located } from '../epub/zip';
import type { BookChapter } from '../types';
import { bookMsAt, type BookParts, type FilePlace, type Place } from '../sync/place';
import { chapterBody } from './bookText';
import type { EbookFiles } from './ebookFiles';
import { chapterFileId, isHeard, partsOf, spansOf, toFilePlace, UNIT_MS, type Chapter, type Span, type TextPlace } from './units';

export interface AudioFile extends Located {
  path: string;
  /** To the end of the last words in it. */
  durationMs: number;
  /** A file of its own in Drive, of the audiobook that is paired with the ebook; else it is inside the EPUB. */
  fileId?: string;
}

/** Kept on the device. One number per sentence in each list, in the order they are spoken. */
export interface NarrationTable {
  v: 1;
  chapters: Chapter[];
  audio: AudioFile[];
  chapter: Uint32Array;
  from: Uint32Array;
  to: Uint32Array;
  file: Uint32Array;
  begin: Uint32Array;
  end: Uint32Array;
  /** The book's contents, by the first sentence of each entry. */
  contents: Array<{ title: string; sentence: number }>;
  /** Of an ebook with an audiobook for its voice: which one, and how the two were put together. */
  of?: string;
}

export interface Sentence {
  index: number;
  place: TextPlace;
  units: number;
  file: number;
  beginMs: number;
  endMs: number;
}

export interface Row {
  chapter: number;
  from: number;
  to: number;
  audio: string;
  begin: number;
  end: number;
}

/** So many files are read at a time. */
const AT_ONCE = 8;
/** A sentence ends here, whatever it says. */
export const MOST_UNITS = 600;
/** Words without an end, before the last pause of their file. */
const NO_END_MS = 1000;
/** So much of a book may come after its narration, as thanks and a page about the author do, and hearing it all still finishes it. */
const MOST_UNSPOKEN = 0.05;
/** The end of a sentence, and what only looks like one. */
export const ENDS = /[.!?…。！？]["'”’»)\]」』]*\s*$/;
export const SHORT = /(?:^|[\s"'“‘«([])(?:Mr|Mrs|Ms|Dr|St|Prof)\.\s*$/;

async function inTurns<T, R>(items: T[], work: (item: T) => Promise<R>, signal: AbortSignal): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
    while (next < items.length) {
      signal.throwIfAborted();
      const i = next++;
      out[i] = await work(items[i]!);
    }
  }));
  return out;
}

/** Without a connection it can be tried again; a damaged file is as if it weren't there. */
const orNothing = <T>(nothing: T) => (err: unknown): T => {
  if (err instanceof BadZipError) return nothing;
  throw err;
};

/** Every end filled in, and only those that go forward in their file: a sentence is looked up by its time. */
function inOrder(clips: Clip[]): Array<Clip & { endMs: number }> {
  const byAudio = new Map<string, Clip[]>();
  for (const clip of clips) {
    const list = byAudio.get(clip.audio);
    if (list) list.push(clip);
    else byAudio.set(clip.audio, [clip]);
  }
  const kept = new Map<Clip, number>();
  for (const list of byAudio.values()) {
    let last: Clip | null = null;
    list.forEach((clip, i) => {
      if (last && clip.beginMs <= last.beginMs) return;
      const next = list[i + 1];
      // One time that is far too high would take all after it with it.
      if (next && clip.beginMs > next.beginMs && next.beginMs > (last?.beginMs ?? -1)) return;
      if (last && kept.get(last)! > clip.beginMs) kept.set(last, clip.beginMs);
      kept.set(clip, clip.endMs ?? (next && next.beginMs > clip.beginMs ? next.beginMs : clip.beginMs + NO_END_MS));
      last = clip;
    });
  }
  return clips.filter((c) => kept.has(c)).map((c) => ({ ...c, endMs: kept.get(c)! }));
}

export interface NarrationInput {
  files: EbookFiles;
  /** The chapters, counted. */
  chapters: Chapter[];
  /** The timing file of each chapter that has one, in reading order. */
  smils: string[];
  toc: Array<{ title: string; place: TextPlace }>;
  signal: AbortSignal;
}

/** Null when nothing in the book can be played. Rejects with NotOnDeviceError without a connection. */
export async function buildNarration({ files, chapters, smils, toc, signal }: NarrationInput): Promise<NarrationTable | null> {
  const chapterAt = new Map(chapters.map((c, i) => [decodedPath(c.path), i]));
  const read = await inTurns([...new Set(smils)], async (path) => parseSmil(await files.text(path).catch(orNothing('')), decodedPath(path)), signal);
  const clips = read.flat().filter((c) => chapterAt.has(c.text) && files.has(c.audio));

  const audio = [...new Set(clips.map((c) => c.audio))];
  const located = new Map((await inTurns(audio, async (path) => [path, await files.locate(path).catch(orNothing(null))] as const, signal)));

  const wanted = new Map<string, Set<string>>();
  for (const { text, id } of clips) {
    const ids = wanted.get(text);
    if (ids) ids.add(id);
    else wanted.set(text, new Set([id]));
  }
  const spans = new Map<string, Map<string, Span>>();
  await inTurns([...wanted], async ([text, ids]) => {
    const path = chapters[chapterAt.get(text)!]!.path;
    const body = await chapterBody(files, path).catch(orNothing(null));
    if (body) spans.set(text, spansOf(body, ids));
  }, signal);

  const rows: Row[] = [];
  let block: Element | null = null;
  let isDone = true;
  for (const clip of inOrder(clips.filter((c) => located.get(c.audio) && (spans.get(c.text)?.get(c.id)?.to ?? 0) > (spans.get(c.text)?.get(c.id)?.from ?? 0)))) {
    const span = spans.get(clip.text)!.get(clip.id)!;
    const chapter = chapterAt.get(clip.text)!;
    const row = rows.at(-1);
    // Words, or parts of one element, of one sentence.
    const goesOn = !!row && !isDone && row.chapter === chapter && row.audio === clip.audio && span.block === block
      && (span.from >= row.to || (span.from >= row.from && span.to <= row.to)) && span.to - row.from <= MOST_UNITS;
    if (goesOn) {
      row.to = Math.max(row.to, span.to);
      row.end = Math.max(row.end, clip.endMs);
    } else rows.push({ chapter, from: span.from, to: span.to, audio: clip.audio, begin: clip.beginMs, end: clip.endMs });
    block = span.block;
    isDone = ENDS.test(span.text) && !SHORT.test(span.text);
  }
  signal.throwIfAborted();
  if (rows.length === 0) return null;

  const order = [...new Set(rows.map((r) => r.audio))];
  const durations = new Map(order.map((path) => [path, 0]));
  for (const r of rows) durations.set(r.audio, Math.max(durations.get(r.audio)!, r.end));
  return tableOf(chapters, rows, order.map((path) => ({ path, durationMs: durations.get(path)!, ...located.get(path)! })), contentsOf(toc, rows));
}

/** `audio`: every sound that the rows name. */
export function tableOf(chapters: Chapter[], rows: Row[], audio: AudioFile[], contents: NarrationTable['contents']): NarrationTable {
  const numbers = (of: (r: Row) => number): Uint32Array => Uint32Array.from(rows, of);
  const fileAt = new Map(audio.map((a, i) => [a.path, i]));
  return {
    v: 1,
    chapters,
    audio,
    chapter: numbers((r) => r.chapter),
    from: numbers((r) => r.from),
    to: numbers((r) => r.to),
    file: numbers((r) => fileAt.get(r.audio)!),
    begin: numbers((r) => r.begin),
    end: numbers((r) => r.end),
    contents,
  };
}

const compare = (a: TextPlace, b: TextPlace): number => a.chapter - b.chapter || a.unit - b.unit;

/** Entries nobody speaks a word of are left out, and of two at one sentence the first stays. */
export function contentsOf(toc: NarrationInput['toc'], rows: Row[]): NarrationTable['contents'] {
  const starts = rows.map((r, i) => ({ place: { chapter: r.chapter, unit: r.from }, i })).sort((a, b) => compare(a.place, b.place));
  const out: NarrationTable['contents'] = [];
  const used = new Set<number>();
  let at = 0;
  const entries = [...toc].sort((a, b) => compare(a.place, b.place));
  entries.forEach(({ title, place }, k) => {
    while (at < starts.length && compare(starts[at]!.place, place) < 0) at++;
    const next = entries.slice(k + 1).find((e) => compare(e.place, place) > 0);
    const first = starts[at];
    if (!first || used.has(first.i) || (next && compare(first.place, next.place) >= 0)) return;
    used.add(first.i);
    out.push({ title, sentence: first.i });
  });
  return out.sort((a, b) => a.sentence - b.sentence);
}

/** A skip goes no further than this from where it was meant to, as some narrations only mark whole paragraphs. */
const MOST_TO_SENTENCE_MS = 20_000;

export class Narration {
  /** The files of the sound, as those of an audiobook. */
  readonly parts: BookParts;
  readonly chapters: BookChapter[];
  /** By file: its sentences, in the order of time. */
  private readonly inFile: number[][];
  /** All of them, in the order of the text. */
  private readonly inText: number[];

  constructor(readonly epubId: string, readonly table: NarrationTable) {
    const count = table.begin.length;
    this.inFile = table.audio.map(() => []);
    for (let i = 0; i < count; i++) this.inFile[table.file[i]!]!.push(i);
    this.inText = Array.from({ length: count }, (_, i) => i).sort((a, b) => compare(this.startOf(a), this.startOf(b)) || a - b);
    const finer = partsOf(epubId, table.chapters, true);
    this.parts = {
      parts: table.audio.map((a) => ({ fileId: chapterFileId(epubId, a.path), durationMs: a.durationMs })),
      read: true,
      whole: this.unspoken <= MOST_UNSPOKEN,
      over: (p) => this.isAfter(p),
      translate: (p) => this.toAudio(p),
      stored: (p) => ({ ...p, bookPositionMs: this.toText(p).bookPositionMs }),
      sentenceStart: (fileId, ms) => {
        const start = this.within(this.parts.parts.findIndex((p) => p.fileId === fileId), ms)?.beginMs ?? 0;
        return start <= ms ? start : 0;
      },
      nextSentence: (fileId, ms) => {
        const next = this.inFile[this.parts.parts.findIndex((p) => p.fileId === fileId)]?.find((i) => table.begin[i]! > ms);
        return next === undefined ? null : table.begin[next]!;
      },
      skipTo: (fileId, toMs, after) => this.skipTo(this.parts.parts.findIndex((p) => p.fileId === fileId), toMs, after),
      finer: { ...finer, translate: (p) => this.toText(p) },
    };
    this.chapters = table.contents.map(({ title, sentence }, i) => ({
      title,
      startMs: i === 0 ? 0 : bookMsAt(table.file[sentence]!, table.begin[sentence]!, this.parts.parts),
    }));
  }

  get count(): number {
    return this.table.begin.length;
  }

  /** The share of the text after the last spoken words. */
  private get unspoken(): number {
    const { chapters, chapter, to } = this.table;
    const before = (end: number): number => chapters.slice(0, end).reduce((sum, c) => sum + c.units, 0);
    const last = this.inText.at(-1);
    const total = before(chapters.length);
    return last === undefined || total === 0 ? 0 : 1 - (before(chapter[last]!) + to[last]!) / total;
  }

  private startOf(i: number): TextPlace {
    return { chapter: this.table.chapter[i]!, unit: this.table.from[i]! };
  }

  sentence(index: number): Sentence | null {
    const t = this.table;
    if (index < 0 || index >= this.count) return null;
    return { index, place: this.startOf(index), units: t.to[index]! - t.from[index]!, file: t.file[index]!, beginMs: t.begin[index]!, endMs: t.end[index]! };
  }

  /** What is spoken then: in a pause what was spoken last, before the first word that one. In a file without any words of the book, as a paired audiobook can have, the last one before it. */
  at(file: number, ms: number): Sentence | null {
    const list = this.inFile[file];
    if (!list) return null;
    return list.length ? this.within(file, ms) : this.sentence(Math.max(0, countUntil(this.table.file, (f) => f < file) - 1));
  }

  /** The same, but only of this file. */
  private within(file: number, ms: number): Sentence | null {
    const list = this.inFile[file];
    if (!list?.length) return null;
    return this.sentence(list[Math.max(0, countUntil(list, (i) => this.table.begin[i]! <= ms) - 1)]!);
  }

  bookMsOf(s: Sentence): number {
    return bookMsAt(s.file, s.beginMs, this.parts.parts);
  }

  /** When the next words after this moment begin in the same file. */
  nextIn(file: number, ms: number): number | null {
    const list = this.inFile[file] ?? [];
    const next = list[countUntil(list, (i) => this.table.begin[i]! <= ms)];
    return next === undefined ? null : this.table.begin[next]!;
  }

  /** See `BookParts.skipTo`. */
  private skipTo(file: number, toMs: number, after: number | null): number {
    const start = this.within(file, toMs)?.beginMs;
    if (start !== undefined && start <= toMs && toMs - start <= MOST_TO_SENTENCE_MS && (after === null || start > after)) return start;
    const next = after === null ? null : this.nextIn(file, toMs);
    return next !== null && next - toMs <= MOST_TO_SENTENCE_MS ? next : toMs;
  }

  /** Where the voice starts for a page: with the first sentence that begins on it, else with the one that goes across it, else with the next one. Null after the last. */
  startingOn(from: TextPlace, end: TextPlace): Sentence | null {
    const next = countUntil(this.inText, (i) => compare(this.startOf(i), from) < 0);
    const first = this.inText[next];
    if (first !== undefined && compare(this.startOf(first), end) < 0) return this.sentence(first);
    const before = this.inText[next - 1];
    if (before !== undefined && this.table.chapter[before] === from.chapter && this.table.to[before]! > from.unit) return this.sentence(before);
    return first === undefined ? null : this.sentence(first);
  }

  private pathOf(p: Place): string | null {
    return p.partFileId?.startsWith(`${this.epubId}!`) ? p.partFileId.slice(this.epubId.length + 1) : null;
  }

  /** The same place as one of the text. Unchanged when it is one, or isn't in this book. */
  toText<P extends Place>(p: P): P | FilePlace {
    const path = isHeard(p) ? this.pathOf(p) : null;
    const s = path === null ? null : this.at(this.table.audio.findIndex((a) => a.path === path), p.partOffsetMs ?? 0);
    return s ? toFilePlace(s.place, this.epubId, this.table.chapters) : p;
  }

  /** The same place as one of the sound: the first sentence from there on, or the last one of all. */
  toAudio<P extends Place>(p: P): P | FilePlace {
    const path = isHeard(p) ? null : this.pathOf(p);
    const chapter = path === null ? -1 : this.table.chapters.findIndex((c) => c.path === path);
    if (chapter < 0) return p;
    const place = { chapter, unit: Math.round((p.partOffsetMs ?? 0) / UNIT_MS) };
    const next = countUntil(this.inText, (i) => compare(this.startOf(i), place) < 0);
    return this.placeOf(this.sentence(this.inText[Math.min(next, this.count - 1)]!)!);
  }

  /** Whether a page has nothing spoken from there on. */
  private isAfter(p: Place): boolean {
    const path = isHeard(p) ? null : this.pathOf(p);
    const chapter = path === null ? -1 : this.table.chapters.findIndex((c) => c.path === path);
    const last = this.inText.at(-1);
    if (chapter < 0 || last === undefined) return false;
    return compare(this.startOf(last), { chapter, unit: Math.round((p.partOffsetMs ?? 0) / UNIT_MS) }) < 0;
  }

  /** The start of a sentence, as a place of the sound. */
  placeOf(s: Sentence): FilePlace {
    return this.placeAt(s.file, s.beginMs);
  }

  placeAt(file: number, ms: number): FilePlace {
    const { parts } = this.parts;
    return this.parts.stored!({ partFileId: parts[file]?.fileId ?? '', partOffsetMs: ms, bookPositionMs: 0 });
  }
}

/** How many from the start on pass, in a list whose passing ones all come first. */
function countUntil(list: ArrayLike<number>, passes: (i: number) => boolean): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (passes(list[mid]!)) low = mid + 1;
    else high = mid;
  }
  return low;
}
