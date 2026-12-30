/** What the voice of a narrated ebook has said, as ranges of the text (plan 8). */
import type { Narration, Sentence } from '../reading/narration';
import { PAGE_UNITS, type Chapter, type TextPlace } from '../reading/units';

export interface TextRange {
  from: number;
  to: number;
  /** Its part of the time, from 0 to 1. */
  share: number;
}

/** So much text without a voice, as a picture or a heading, belongs to what is around it. */
const MOST_SILENT_UNITS = 2 * PAGE_UNITS;

/** A place as units of the whole text. */
export function unitsAt(place: TextPlace, chapters: Chapter[]): number {
  let units = 0;
  for (let i = 0; i < place.chapter; i++) units += chapters[i]?.units ?? 0;
  return units + place.unit;
}

/** A moment of the sound: how far into its sentence, too. */
function momentAt(n: Narration, s: Sentence, ms: number): number {
  const way = s.endMs > s.beginMs ? Math.min(1, Math.max(0, (ms - s.beginMs) / (s.endMs - s.beginMs))) : 0;
  return Math.round(unitsAt(s.place, n.table.chapters) + s.units * way);
}

export function heardUnit(n: Narration, file: number, ms: number): number | null {
  const s = n.at(file, ms);
  return s && momentAt(n, s, ms);
}

/** Several when the voice leaves out much in between, or goes back in the text. */
export function heardText(n: Narration, file: number, fromMs: number, toMs: number): TextRange[] {
  const first = n.at(file, fromMs);
  const last = n.at(file, toMs);
  if (!first || !last || toMs <= fromMs) return [];
  const starts: number[] = [];
  const ranges: Array<{ from: number; to: number; ms: number }> = [];
  // Sentences are numbered as they are spoken, and those of one file stand together.
  for (let i = first.index; i <= last.index; i++) {
    const s = n.sentence(i);
    if (!s || s.file !== file) continue;
    const from = i === first.index ? momentAt(n, s, fromMs) : unitsAt(s.place, n.table.chapters);
    const to = i === last.index ? momentAt(n, s, toMs) : unitsAt(s.place, n.table.chapters) + s.units;
    const beginMs = Math.max(fromMs, s.beginMs);
    const before = ranges.at(-1);
    if (before && from >= before.to && from - before.to <= MOST_SILENT_UNITS) before.to = Math.max(before.to, to);
    else {
      ranges.push({ from, to, ms: 0 });
      starts.push(ranges.length === 1 ? fromMs : beginMs);
    }
  }
  ranges.forEach((r, i) => (r.ms = (starts[i + 1] ?? toMs) - starts[i]!));
  return ranges.filter((r) => r.to > r.from).map(({ from, to, ms }) => ({ from, to, share: Math.min(1, Math.max(0, ms / (toMs - fromMs))) }));
}
