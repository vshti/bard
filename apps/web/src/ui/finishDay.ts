/** About when a book will be done at the usual pace, for its page. An estimate, and never something to keep up with. Pure. */
import type { IndexEntry } from '../core/library/index';
import { UNIT_MS } from '../core/reading/units';
import { roundOf } from '../core/stats/marks';
import { dateOf, dayOf, daysOf, secsOf, type Listed } from '../core/stats/sums';
import type { ProgressRecord } from '../core/sync/records';
import { isEbook, type Book } from '../core/types';
import { paceOf, readingPace, speedOf } from './bookStats';
import { progressOf } from './libraryView';
import { listenedAtOf } from './stores/place';
import type { Statistics } from './stores/statistics';

/** The pace is that of the last days: it changes with the listener. */
const LAST_DAYS = 14;
const OWN_FROM_DAYS = 2;
const OWN_FROM_SECS = 600;
/** Of all books together, for one that was only just begun. */
const USUAL_DAYS = 28;
const USUAL_FROM_DAYS = 5;
/** Farther away it is no estimate any more. */
const FARTHEST = 365;
const BY_MONTH_FROM = 60;

const weekday = new Intl.DateTimeFormat('en', { weekday: 'long' });
const date = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long' });
const month = new Intl.DateTimeFormat('en', { month: 'long' });

/** How much of a book these went through; what was gone through twice counts once. */
function covered(list: Listed[]): number {
  let sum = 0;
  let end = -Infinity;
  for (const { from, to } of [...list].sort((a, b) => a.from - b.from)) {
    sum += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return sum;
}

/** Days from the first of these on. One that has only begun counts once there is something of it. */
const spanOf = (list: Listed[], today: number): number => {
  const days = daysOf(list);
  return today - days[0]! + (days.at(-1) === today ? 1 : 0);
};

/** Seconds of listening or reading a day, over all books; null when there is too little to tell. */
export function usualDay(all: Listed[], now: number): number | null {
  const today = dayOf(now / 1000);
  const last = all.filter((s) => dayOf(s.at) > today - USUAL_DAYS);
  return daysOf(last).length >= USUAL_FROM_DAYS ? secsOf(last) / spanOf(last, today) : null;
}

/** How long so much of a book takes this listener, in seconds. `units`: seconds of sound, or characters of text. */
export function secsFor(all: Listed[], book: Book, units: number, speed = 1): number {
  const own = all.filter((s) => s.book === book.id);
  if (!isEbook(book)) return units / (speedOf(own) ?? speed);
  const heard = secsOf(own, 'L') > secsOf(own, 'R') ? paceOf(own, 'L') : null;
  return units / (heard ?? readingPace(all, book.id) / 60);
}

type Place = Pick<ProgressRecord, 'bookPositionMs' | 'finished' | 'speed' | 'updatedAt' | 'listenedAt'>;

/** In how many days, 0 for today; null when nobody can tell. */
export function daysToFinish(counted: Statistics | null, book: Book, entry: IndexEntry | undefined, record: Place | undefined, now: number): number | null {
  if (!counted || !record || record.finished || record.bookPositionMs <= 0) return null;
  const { ms, totalMs } = progressOf(entry, record as ProgressRecord);
  const unit = isEbook(book) ? UNIT_MS : 1000;
  const left = (totalMs > 0 ? totalMs / unit : (counted.lists.books[book.id]?.length ?? 0)) - ms / unit;
  const today = dayOf(now / 1000);
  const since = today - dayOf(Date.parse(listenedAtOf(record as ProgressRecord)) / 1000);
  if (left <= 0 || !(since < LAST_DAYS)) return null;

  const { all } = counted.lists;
  const round = roundOf(counted.marks, book.id) / 1000;
  const own = all.filter((s) => s.book === book.id && s.at >= round && dayOf(s.at) > today - LAST_DAYS);
  let days: number;
  let done: number;
  if (daysOf(own).length >= OWN_FROM_DAYS && secsOf(own) >= OWN_FROM_SECS) {
    const aDay = covered(own) / spanOf(own, today);
    days = left / aDay;
    done = covered(own.filter((s) => dayOf(s.at) === today)) / aDay;
  } else {
    const aDay = usualDay(all, now);
    if (aDay === null) return null;
    days = secsFor(all, book, left, record.speed) / aDay;
    done = secsOf(all.filter((s) => dayOf(s.at) === today)) / aDay;
  }
  // What was done today is no longer to be had from it.
  const last = Math.ceil(Math.min(1, done) + days) - 1;
  return last <= FARTHEST ? Math.max(0, last) : null;
}

/** "Done around Thursday"; empty when nobody can tell. */
export function finishText(counted: Statistics | null, book: Book, entry: IndexEntry | undefined, record: Place | undefined, now = Date.now()): string {
  const days = daysToFinish(counted, book, entry, record, now);
  if (days === null) return '';
  if (days === 0) return 'Probably done today';
  if (days === 1) return 'Done around tomorrow';
  const on = dateOf(dayOf(now / 1000) + days);
  return `Done around ${(days < 7 ? weekday : days < BY_MONTH_FROM ? date : month).format(on)}`;
}
