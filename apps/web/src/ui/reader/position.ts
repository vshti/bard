import { PAGE_UNITS, type Chapter, type TextPlace } from '../../core/reading/units';
import type { Shown } from './bookView';

/** How much of the book is before the page. The last page is all of it. */
export function bookPosition(list: Chapter[], shown: Pick<Shown, 'place' | 'atEnd'> | null): { percent: number; exact: number } {
  if (!shown) return { percent: 0, exact: 0 };
  if (shown.atEnd) return { percent: 100, exact: 100 };
  const all = list.reduce((sum, c) => sum + c.units, 0);
  const before = list.slice(0, shown.place.chapter).reduce((sum, c) => sum + c.units, 0);
  const here = Math.min(shown.place.unit, list[shown.place.chapter]?.units ?? 0);
  const exact = all > 0 ? Math.min(100, ((before + here) / Math.max(all, PAGE_UNITS)) * 100) : 0;
  return { percent: Math.min(99, Math.floor(exact)), exact };
}

export const bookUnits = (list: Chapter[]): number => list.reduce((sum, c) => sum + c.units, 0);

/** Where so many units of the whole book lead: always into a chapter that is part of the way through it. */
export function placeAt(list: Chapter[], units: number): TextPlace {
  let left = Math.max(0, Math.min(units, bookUnits(list) - 1));
  for (let chapter = 0; chapter < list.length; chapter++) {
    const own = list[chapter]!.units;
    if (left < own) return { chapter, unit: left };
    left -= own;
  }
  return { chapter: 0, unit: 0 };
}
