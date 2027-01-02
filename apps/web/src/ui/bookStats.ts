/** Plan 9: what one book's statistics say. Pure. */
import type { IndexEntry } from '../core/library/index';
import { unitsAt } from '../core/stats/heardText';
import type { Narration } from '../core/reading/narration';
import { PAGE_UNITS, UNIT_MS } from '../core/reading/units';
import { guessOf, roundOf } from '../core/stats/marks';
import { byHour, daysOf, peakOf, secsOf, shareOf, sittingsOf, unitsOf, type Listed, type Mode, type Share } from '../core/stats/sums';
import { isEbook, type Book } from '../core/types';
import { progressOf } from './libraryView';
import type { Statistics } from './stores/statistics';

const dayFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long' });
const dayWithYear = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' });

export function durationText(secs: number): string {
  const mins = Math.round(secs / 60);
  if (mins < 1) return secs > 0 ? '<1m' : '0m';
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
}
/** "December 5", and the year when it isn't this one. */
export function dayText(at: number, now = Date.now()): string {
  const d = new Date(at * 1000);
  return (d.getFullYear() === new Date(now).getFullYear() ? dayFormat : dayWithYear).format(d);
}
/** Without the odd space that some browsers put before AM. */
export const clockTime = (atMs: number): string => timeFormat.format(atMs).replace(/\s/g, ' ');
const clockText = (at: number): string => clockTime(at * 1000);
export function timesText(at: number, end: number): string {
  const [a, z] = [clockText(at), clockText(end)];
  if (a === z) return a;
  return `${a.slice(-2) === z.slice(-2) ? a.slice(0, -3) : a} to ${z}`;
}
export const hourText = (hour: number): string => (hour === 0 ? 'midnight' : hour === 12 ? 'noon' : `${hour % 12} ${hour < 12 ? 'AM' : 'PM'}`);
export function peakText(hours: number[]): string {
  const peak = peakOf(hours);
  return peak ? `${hourText(peak[0])} and ${hourText(peak[1])}` : '';
}
export const times = (n: number, one: string, more = `${one}s`): string => `${n.toLocaleString('en')} ${n === 1 ? one : more}`;

/** A chapter by its name, and where it begins: in the units of the book's statistics. */
export interface Mark {
  title: string;
  at: number;
}
export function marksOf(entry: IndexEntry | undefined, narration: Narration | undefined): Mark[] {
  if (narration) {
    return narration.table.contents.map(({ title, sentence }, i) => ({ title, at: i === 0 ? 0 : unitsAt(narration.sentence(sentence)!.place, narration.table.chapters) }));
  }
  return entry && entry.chapters.length > 1 ? entry.chapters.map(({ title, startMs }) => ({ title, at: startMs / 1000 })) : [];
}
export const markAt = (marks: Mark[], unit: number): Mark | undefined => marks.filter((m) => m.at <= unit).at(-1) ?? marks[0];

export interface BookStats {
  /** Of the present round, in order of time. */
  list: Listed[];
  /** How the listening and the reading share the book; null for a book that has only one of them. */
  share: Share | null;
  way: Mode;
  secs: number;
  /** In earlier rounds: before the book was reset. */
  secsBefore: number;
  days: number;
  isFinished: boolean;
  /** Percent of the book. */
  place: number;
  length: number;
}

/** Null when there is nothing to say. */
export function bookStats(all: Statistics, book: Book, entry: IndexEntry | undefined, record: { bookPositionMs: number; finished: boolean } | undefined): BookStats | null {
  const round = roundOf(all.marks, book.id) / 1000;
  const every = all.lists.all.filter((s) => s.book === book.id);
  const list = every.filter((s) => s.at >= round);
  const ebook = isEbook(book);
  const { ms, totalMs } = record ? progressOf(entry, record) : { ms: 0, totalMs: ebook ? (entry?.ebook?.textMs ?? 0) : 0 };
  const unit = ebook ? UNIT_MS : 1000;
  const length = totalMs > 0 ? totalMs / unit : (all.lists.books[book.id]?.length ?? 0);
  const isFinished = record?.finished ?? false;
  const isNarrated = ebook && (entry?.ebook?.narrated || list.some((s) => s.way === 'L'));
  const share = isNarrated && length > 0 ? shareOf(list, { length, place: record ? ms / unit : null, isFinished, guess: guessOf(all.marks, book.id) }) : null;
  if (every.length === 0 && !(share && share.unseen >= 3)) return null;
  return {
    list, share, isFinished, length,
    way: ebook ? 'R' : 'L',
    secs: secsOf(list),
    secsBefore: secsOf(every) - secsOf(list),
    days: daysOf(list).length,
    place: length > 0 ? Math.min(100, (ms / unit / length) * 100) : 0,
  };
}

/** What the percents are of. */
export function shareIsOf({ share, isFinished }: BookStats): string {
  if (!share) return '';
  const gone = Math.round((share.reached / share.length) * 100);
  return isFinished || gone >= 100 ? 'Of the whole book' : `Of the ${gone}% so far`;
}

const LEAST_FOR_PACE = 300;
/** Units a second; null when there is too little to tell. */
export const paceOf = (list: Listed[], way: Mode): number | null => (secsOf(list, way) >= LEAST_FOR_PACE ? unitsOf(list, way) / secsOf(list, way) : null);
/** Characters a minute of a calm reader, about 200 words. */
export const USUAL_PACE = 1000;
/** So much reading shows a pace of its own: 10 minutes, and in one book half an hour. */
const OWN_PACE_FROM = 600;
const BOOK_PACE_FROM = 1800;
/** The pace is that of the last hours: it changes with the reader. */
const PACE_OF_LAST = 5 * 3600;
/** 60 to 800 words a minute. Beyond it is leafing, or a page left open. */
const [SLOWEST, FASTEST] = [300, 4000];

/** Characters a minute that this reader reads, in this book if there is enough of it, else in all of them. */
export function readingPace(list: Listed[], bookId: string): number {
  const read = list.filter((s) => s.way === 'R' && s.secs > 0);
  const own = read.filter((s) => s.book === bookId);
  const last: Listed[] = [];
  const from = secsOf(own) >= BOOK_PACE_FROM ? own : read;
  for (let i = from.length - 1; i >= 0 && secsOf(last) < PACE_OF_LAST; i--) last.unshift(from[i]!);
  if (secsOf(last) < OWN_PACE_FROM) return USUAL_PACE;
  return Math.min(FASTEST, Math.max(SLOWEST, (unitsOf(last, 'R') / secsOf(last)) * 60));
}
export const pagesAnHour = (list: Listed[]): number | null => {
  const pace = paceOf(list, 'R');
  return pace === null ? null : Math.round((pace * 3600) / PAGE_UNITS);
};
export function speedOf(list: Listed[]): number | null {
  const heard = list.filter((s) => s.way === 'L' && s.speed > 0);
  const secs = secsOf(heard);
  return secs > 0 ? Math.round((heard.reduce((sum, s) => sum + s.speed * s.secs, 0) / secs) * 20) / 20 : null;
}
/** The usual length of a chapter: half of them are longer. */
export function usualChapter(marks: Mark[], length: number): number | null {
  const sizes = marks.map((m, i) => (marks[i + 1]?.at ?? length) - m.at).filter((size) => size > 0).sort((a, b) => a - b);
  return sizes.length > 1 ? sizes[Math.floor(sizes.length / 2)]! : null;
}
export function switchesOf(list: Listed[]): number {
  const ways = sittingsOf(list).map((s) => s.way);
  return ways.filter((w, i) => i > 0 && w !== ways[i - 1]).length;
}
/** "You listen mostly between 9 PM and midnight, and read mostly between 7 AM and 10 AM." */
export function habitText(list: Listed[]): string {
  const [l, r] = [peakText(byHour(list, 'L')), peakText(byHour(list, 'R'))];
  if (l && l === r) return `You listen and read mostly between ${l}.`;
  const parts = [l && `listen mostly between ${l}`, r && `read mostly between ${r}`].filter(Boolean);
  return parts.length > 0 ? `You ${parts.join(', and ')}.` : '';
}
/** Where a sitting went: chapters by their names, else percents. */
export function whereText(from: number, to: number, marks: Mark[], length: number): string {
  if (marks.length > 0) {
    const [a, z] = [markAt(marks, from), markAt(marks, Math.max(from, to - 1))];
    return a === z ? (a?.title ?? '') : `${a?.title} to ${z?.title}`;
  }
  if (length <= 0) return '';
  const [a, z] = [Math.floor((from / length) * 100), Math.min(100, Math.ceil((to / length) * 100))];
  return `from ${a}% to ${z}%`;
}
