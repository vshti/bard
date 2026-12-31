/**
 * What hardcover.app says of the series in the library: all their books, also those that aren't there or not out yet. Kept
 * on this device alone, as each can ask for itself. It is found by the books that are matched.
 */
import { get, writable, type Readable } from 'svelte/store';
import type { Ask } from '../core/hardcover/client';
import { fieldOf, type Link } from '../core/hardcover/records';
import { likelySeries, membershipsOf, seriesBooks, type HardcoverSeries } from '../core/hardcover/series';
import type { Library } from '../core/types';
import type { KeyValueStore } from '../platform/types';

export type { HardcoverSeries, SeriesBook } from '../core/hardcover/series';

export const SERIES_BOOKS_KEY = 'bard-hardcover-series';
/** A new release date is worth a question each week. */
const AGE_MS = 7 * 86_400_000;

export interface KnownSeries {
  /** Null: Hardcover has none for these books. */
  there: HardcoverSeries | null;
  /** The Hardcover books it was found by. */
  by: string;
  askedAt: number;
}

export interface SeriesBooks {
  known: Readable<Record<string, KnownSeries>>;
  load(): Promise<void>;
  /** Asks about these series, or all, where that isn't known or old; `anew`: in any case. Rejects without an answer. */
  learn(seriesIds?: string[], anew?: boolean): Promise<void>;
}

export const matchIn = (link: Link | undefined): number | undefined => fieldOf(link, 'match')?.id;

export function createSeriesBooks(deps: { ask: Ask; links: Readable<Record<string, Link>>; library: Readable<Library>; local: KeyValueStore; now: () => Date }): SeriesBooks {
  const known = writable<Record<string, KnownSeries>>({});
  const matchesOf = (seriesId: string): number[] => {
    const links = get(deps.links);
    const ids = (get(deps.library).series[seriesId]?.bookIds ?? []).map((id) => matchIn(links[id])).filter((id) => id !== undefined);
    return [...new Set(ids)].sort((a, b) => a - b);
  };

  const learnNow = async (seriesIds: string[] | undefined, anew: boolean): Promise<void> => {
    const { series } = get(deps.library);
    const at = deps.now().getTime();
    const due = (seriesIds ?? Object.keys(series)).flatMap((id) => {
      const [title, matches, before] = [series[id]?.title, matchesOf(id), get(known)[id]];
      const isFresh = before && before.by === matches.join() && Math.abs(at - before.askedAt) < AGE_MS;
      return title === undefined || matches.length === 0 || (isFresh && !anew) ? [] : [{ id, title, matches }];
    });
    if (due.length === 0) return;
    const all = await membershipsOf(deps.ask, [...new Set(due.flatMap((d) => d.matches))]);
    const heads = new Map(due.map((d) => [d.id, likelySeries(d.title, d.matches, all)]));
    const books = await seriesBooks(deps.ask, [...new Set([...heads.values()].flatMap((h) => (h ? [h.id] : [])))]);
    const news = due.map(({ id, matches }) => [id, { there: books.get(heads.get(id)?.id ?? 0) ?? null, by: matches.join(), askedAt: at }] as const);
    // What is no series of the library any more goes.
    const now = get(deps.library).series;
    known.update((k) => Object.fromEntries(Object.entries({ ...k, ...Object.fromEntries(news) }).filter(([id]) => now[id])));
    await deps.local.set(SERIES_BOOKS_KEY, get(known)).catch(() => {}); // asked again at the next start
  };

  let loaded: Promise<void> | null = null;
  const load = (): Promise<void> =>
    (loaded ??= deps.local.get<Record<string, KnownSeries>>(SERIES_BOOKS_KEY).then((stored) => {
      if (stored && typeof stored === 'object') known.update((k) => ({ ...stored, ...k }));
    }));

  let line: Promise<unknown> = Promise.resolve();
  return {
    known,
    load,
    learn(seriesIds, anew = false) {
      // One after the other: the second then finds what the first has learned.
      const run = line.then(() => load().catch(() => {})).then(() => learnNow(seriesIds, anew));
      line = run.catch(() => {});
      return run;
    },
  };
}
