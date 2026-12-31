/** What the library check-up finds, as the library, its index and Hardcover's answers come in. */
import { derived, readable, type Readable } from 'svelte/store';
import type { Link } from '../../app/hardcover';
import { matchIn, type KnownSeries } from '../../app/seriesBooks';
import { problemsIn, type Problems } from '../../core/library/checkup';
import { dayText } from '../hardcoverText';
import { coverUrls, indexEntries, library, settledProblems, shownLibrary, type AppContext } from './app';

export interface Sorted {
  open: Problems;
  /** What the reader said is fine. */
  settled: Problems;
}

export const countOf = (p: Problems): number => p.broken.length + p.doubles.length + p.holes.length + p.coverless.length;

function only(p: Problems, wanted: (key: string) => boolean): Problems {
  const keep = <T extends { key: string }>(list: T[]): T[] => list.filter(({ key }) => wanted(key));
  return { broken: keep(p.broken), doubles: keep(p.doubles), holes: keep(p.holes), coverless: keep(p.coverless) };
}

export function watchProblems(ctx: AppContext | null): Readable<Sorted> {
  const all = derived([library, shownLibrary, indexEntries, coverUrls, ctx?.hardcover?.links ?? readable<Record<string, Link>>({}), ctx?.seriesBooks?.known ?? readable<Record<string, KnownSeries>>({})], ([$library, $shown, $index, $covers, $links, $known]) =>
    problemsIn({ library: $library, index: $index, matchOf: (id) => matchIn($links[id]) }, $shown, (id) => !!$covers[id], (id) => $known[id]?.there ?? null, dayText()),
  );
  return derived([all, settledProblems], ([$all, $settled]) => ({ open: only($all, (key) => !$settled.has(key)), settled: only($all, (key) => $settled.has(key)) }));
}
