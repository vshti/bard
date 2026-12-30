/** Plan 8: half a year of invented listening and reading, for the demo with `?demo=statistics`. The same at every start. */
import { logText, monthOf, type BookFacts, type MonthLog, type Stretch } from '../core/stats/stretch';
import { countUnits, toFilePlace, type Chapter } from '../core/reading/units';
import type { FilePlace } from '../core/sync/place';
import { TIDEWATER } from './demoBooks';
import { DEMO_IDS } from './demoLibrary';

const COMPASS_UNITS = 38_000;

const chapters: Chapter[] = TIDEWATER().chapters!.map(({ path, body, aside }) => ({
  path: path!,
  units: aside ? 0 : countUnits(new DOMParser().parseFromString(body!, 'text/html').body),
}));
const TIDEWATER_UNITS = chapters.reduce((sum, c) => sum + c.units, 0);

const BOOKS: Record<string, BookFacts> = {
  'demo-ember-1': { kind: 'a', length: 41_000, title: 'Book 1 - Kindling' },
  'demo-ember-2': { kind: 'a', length: 38_000, title: 'Book 2 - Flame' },
  'demo-frost': { kind: 'a', length: 29_000, title: 'Book 1 - Frost' },
  [DEMO_IDS.finished]: { kind: 'a', length: 33_000, title: 'Salt and Starlight' },
  [DEMO_IDS.partial]: { kind: 'a', length: 50_000, title: 'The Lantern Road' },
  [DEMO_IDS.unavailable]: { kind: 'a', length: 30_000, title: 'The Vanished Atlas' },
  [DEMO_IDS.ebook]: { kind: 't', length: COMPASS_UNITS, title: 'The Paper Compass' },
  [DEMO_IDS.narrated]: { kind: 't', length: TIDEWATER_UNITS, title: 'Tidewater' },
};

/** The files in Drive, by name; and where Tidewater is. */
export function demoStats(now: Date): { files: Record<string, string>; tidewater: FilePlace } {
  let seed = 11;
  const random = (): number => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const phone: Stretch[] = [];
  const reader: Stretch[] = [];
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getHours() < 4 ? 1 : 0));
  const at = (daysAgo: number, hour: number, minute: number): number => new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, hour, minute).getTime() / 1000;
  const late = now.getTime() / 1000;
  const add = (s: Stretch): void => void (s.at + s.secs < late && (s.way === 'R' ? reader : phone).push(s));

  // One audiobook after another, in the morning and at night.
  let day = 175;
  for (const book of ['demo-ember-1', 'demo-ember-2', DEMO_IDS.unavailable, 'demo-frost', DEMO_IDS.finished, DEMO_IDS.partial]) {
    const { length } = BOOKS[book]!;
    const end = book === DEMO_IDS.partial ? length * 0.4 : length;
    for (let from = 0; from < end && day >= 0; day--) {
      for (const hour of random() < 0.25 ? [] : random() < 0.4 ? [8, 22] : [random() < 0.5 ? 17 : 22]) {
        const to = Math.min(end, from + 1500 + Math.floor(random() * 2400));
        if (to <= from) break;
        add({ book, way: 'L', from, to, at: at(day, hour, Math.floor(random() * 25)), secs: Math.round((to - from) / 1.25), speed: 1.25 });
        from = to;
      }
    }
    if (end === length) add({ book, way: 'F', from: 0, to: 0, at: at(day + 1, 23, 30), secs: 0, speed: 0 });
  }
  // An ebook that is only read.
  for (let i = 0, from = 0; from < COMPASS_UNITS * 0.6; i++, from += 2800) {
    add({ book: DEMO_IDS.ebook, way: 'R', from, to: from + 2800, at: at(40 - i * 3, 7, 30 + (i % 3) * 5), secs: 1100 + (i % 4) * 130, speed: 0 });
  }
  // And one both ways: a part is missing, and some pages were read again after they were heard.
  const page = TIDEWATER_UNITS / 14;
  const how: Array<[daysAgo: number, hour: number, way: 'L' | 'R', from: number, to: number]> = [
    [6, 21, 'R', 0, 2], [5, 8, 'L', 2, 3], [5, 21, 'R', 3, 4], [4, 17, 'L', 5.6, 7], [3, 21, 'R', 6, 7],
    [2, 8, 'L', 7, 7.8], [2, 21, 'R', 7.8, 8.4], [1, 17, 'L', 8.4, 9.2], [1, 22, 'R', 9.2, 9.8],
  ];
  for (const [ago, hour, way, from, to] of how) {
    const secs = Math.round((to - from) * (way === 'L' ? 380 : 290));
    add({ book: DEMO_IDS.narrated, way, from: Math.round(from * page), to: Math.round(to * page), at: at(ago, hour, 40), secs, speed: way === 'L' ? 1.25 : 0 });
  }

  const files: Record<string, string> = {};
  for (const [device, rows] of [['demo-phone', phone], ['demo-boox', reader]] as const) {
    const months = new Map<string, MonthLog>();
    for (const r of rows.sort((a, b) => a.at - b.at)) months.set(monthOf(r.at), { books: BOOKS, rows: [...(months.get(monthOf(r.at))?.rows ?? []), r] });
    for (const [month, log] of months) files[`stats/${device}/${month}.json`] = logText(log);
  }
  let unit = Math.round(9.8 * page);
  let chapter = 0;
  while (unit >= chapters[chapter]!.units) unit -= chapters[chapter++]!.units;
  return { files, tidewater: toFilePlace({ chapter, unit }, DEMO_IDS.narrated, chapters) };
}
