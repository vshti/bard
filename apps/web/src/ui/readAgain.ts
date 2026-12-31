/** Reading a finished book again, and what is said of the times before. */
import type { PastReading } from '../core/library/readings';
import { secsOf, type Listed } from '../core/stats/sums';
import { isEbook, type Book } from '../core/types';
import { dayText } from './bookStats';

/** Of one that can be both read and heard: neither. */
export const againName = (book: Book, isNarrated: boolean): string => (isNarrated ? 'Start again' : isEbook(book) ? 'Read again' : 'Listen again');

/** "Finished once before, April 10"; empty for a book that is on its first time. */
export function pastText(past: PastReading[] | undefined, now = Date.now()): string {
  if (!past?.length) return '';
  const last = past.at(-1)!.to;
  const often = past.length === 1 ? 'once' : past.length === 2 ? 'twice' : `${past.length} times`;
  return `Finished ${often} before${last === null ? '' : `, ${past.length > 1 ? 'last on ' : ''}${dayText(last, now)}`}`;
}

/** The days of each time before and how long it took, the last one first. `list`: all that was counted of the book. */
export function pastTimes(past: PastReading[] | undefined, list: Listed[], now = Date.now()): Array<{ days: string; secs: number }> {
  return (past ?? [])
    .map(({ from, to, since, until }) => {
      const [a, z] = [from === null ? '' : dayText(from, now), to === null ? '' : dayText(to, now)];
      const days = a && z && a !== z ? `${a} to ${z}` : z ? (a ? z : `Until ${z}`) : a ? `From ${a}` : 'Days not known';
      return { days, secs: secsOf(list.filter((s) => s.at * 1000 >= since && s.at * 1000 < until)) };
    })
    .reverse();
}
