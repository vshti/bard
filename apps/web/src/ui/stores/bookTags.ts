/** What is known of each book that shows beyond the library itself, from the reader's edits and Hardcover. */
import { derived, readable, type Readable } from 'svelte/store';
import type { Link } from '../../app/hardcover';
import { saidOf } from '../bookFacts';
import type { BookTags } from '../libraryChoice';
import { getAppContext, indexEntries, countedProgress, shownLibrary } from './app';

/** For the life of a screen: it takes the app context as it is now. */
export function bookTags(): Readable<Record<string, BookTags>> {
  const hardcover = getAppContext()?.hardcover;
  const links = hardcover?.links ?? readable<Record<string, Link>>({});
  return derived([shownLibrary, indexEntries, countedProgress, links], ([$library, $index, $progress, $links]) => {
    const out: Record<string, BookTags> = {};
    for (const id of Object.keys($library.books)) {
      const there = hardcover?.stateOf($links[id], $progress[id]);
      const { genres, moods, year } = saidOf($index[id], there?.details);
      out[id] = { genres, moods, year: year ?? undefined, rating: there?.details?.rating, shelf: there?.shelf?.status };
    }
    return out;
  });
}
