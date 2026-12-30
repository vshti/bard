/** What was listened to and read lately in one book, so that the listener can go back to where they were. Pure. */
import type { Narration } from '../reading/narration';
import { PAGE_UNITS, toFilePlace } from '../reading/units';
import type { FilePlace } from '../sync/place';
import type { BookFacts } from './stretch';
import type { Listed, Mode } from './sums';

/** A stretch without a jump in it. Places are as in `Stretch`. */
export interface Past {
  way: Mode;
  from: number;
  to: number;
  at: number;
  end: number;
  /** Without its pauses. */
  secs: number;
  device: string;
}

/** A longer pause begins a new line. */
const PAUSE_SECS = 300;
/** Whoever goes on this near to where they were made no jump: a skip by some seconds, a rewind, a page. */
const NEAR = { a: 60, t: PAGE_UNITS };
/** Less is a look on the way to somewhere else. */
const LEAST_SECS = 10;
const MOST = 100;

/** Newest first. `list`: in order of time. */
export function historyOf(list: Listed[], book: string, kind: BookFacts['kind']): Past[] {
  const out: Past[] = [];
  for (const s of list) {
    if (s.book !== book || s.secs <= 0) continue;
    const last = out.at(-1);
    const isOn = last && last.way === s.way && last.device === s.device && s.at - last.end <= PAUSE_SECS && Math.abs(s.from - last.to) <= NEAR[kind];
    if (isOn) {
      last.to = s.to;
      last.from = Math.min(last.from, s.from);
      last.end = Math.max(last.end, s.at + s.secs);
      last.secs += s.secs;
    } else out.push({ way: s.way, from: s.from, to: s.to, at: s.at, end: s.at + s.secs, secs: s.secs, device: s.device });
  }
  return out.filter((p) => p.secs >= LEAST_SECS).slice(-MOST).reverse();
}

/** The sentence at this unit of the whole text, as a place of the sound; the next one where nobody speaks, the last after the end. */
export function placeOfUnit(n: Narration, unit: number): FilePlace {
  const { chapters } = n.table;
  let chapter = 0;
  let rest = unit;
  while (chapter < chapters.length - 1 && rest >= chapters[chapter]!.units) rest -= chapters[chapter++]!.units;
  const place = { chapter, unit: rest };
  const found = n.startingOn(place, place);
  return found ? n.placeOf(found) : n.toAudio(toFilePlace(place, n.epubId, chapters));
}
