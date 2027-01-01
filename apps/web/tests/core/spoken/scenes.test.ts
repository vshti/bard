import { expect, it } from 'vitest';
import type { IndexEntry } from '../../../src/core/library/index';
import type { Line, Transcript } from '../../../src/core/spoken/record';
import { scenesIn } from '../../../src/core/spoken/scenes';

const MIN = 60_000;

/** Lines of five seconds, with a second after each, and longer pauses after some of them. */
function lines(count: number, longer: Record<number, number>): Line[] {
  const out: Line[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    out.push([at, at + 5_000, 'Words.']);
    at += 5_000 + (longer[i] ?? 800);
  }
  return out;
}
const said = (...parts: Line[][]): Transcript => ({
  schemaVersion: 1,
  bookId: 'b',
  updatedAt: '',
  parts: parts.map((l, i) => ({ fileId: `f${i}`, size: 1, toMs: l.at(-1)![1], whole: true, lines: l })),
});
const entry = (durations: number[], chapters: IndexEntry['chapters'] = []): IndexEntry =>
  ({ bookId: 'b', parts: durations.map((durationMs, i) => ({ fileId: `f${i}`, durationMs })), chapters, meta: {} }) as unknown as IndexEntry;

it('begins a scene after the longest pauses, and not after every paragraph', () => {
  const text = said(lines(200, { 20: 1_300, 50: 3_000, 70: 1_400, 120: 2_500, 125: 2_200 }));
  const scenes = scenesIn(text, entry([20 * MIN]));
  const after = (i: number): number => text.parts[0]!.lines[i]![1] + 300;
  // The one at 125 comes too soon after a longer one.
  expect(scenes).toEqual([0, after(50), after(120)]);
});

it('counts the chapters, in all the files of the book', () => {
  const text = said(lines(100, {}), lines(100, { 60: 3_000 }));
  const chapters = [{ title: 'One', startMs: 0 }, { title: 'Two', startMs: 7 * MIN }, { title: 'Three', startMs: 12 * MIN }];
  expect(scenesIn(text, entry([10 * MIN, 10 * MIN], chapters))).toEqual([0, 7 * MIN, 12 * MIN, 10 * MIN + text.parts[1]!.lines[60]![1] + 300]);
});

it('takes no file for a chapter that is only called Part 2', () => {
  const chapters = [{ title: 'Part 1', startMs: 0 }, { title: 'Part 2', startMs: 10 * MIN }];
  expect(scenesIn(said(lines(100, {}), lines(100, {})), entry([10 * MIN, 10 * MIN], chapters))).toEqual([0]);
});

it('knows none where every pause is as long, without a text, and with guessed lengths', () => {
  const slow = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [i, 1_800]));
  expect(scenesIn(said(lines(200, slow)), entry([20 * MIN]))).toEqual([0]);
  expect(scenesIn({ ...said(lines(1, {})), parts: [] }, entry([20 * MIN]))).toEqual([]);
  expect(scenesIn(said(lines(200, { 50: 3_000 })), { ...entry([20 * MIN]), durationEstimated: true } as IndexEntry)).toEqual([]);
});
