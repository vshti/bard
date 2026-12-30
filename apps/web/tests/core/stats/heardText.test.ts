import { expect, test } from 'vitest';
import { heardText, heardUnit } from '../../../src/core/stats/heardText';
import type { Narration, Sentence } from '../../../src/core/reading/narration';

/** [chapter, unit, units, beginMs, endMs] of one file. */
const narration = (...list: Array<[number, number, number, number, number]>): Narration => {
  const all = list.map(([chapter, unit, units, beginMs, endMs], index) => ({ index, file: 0, place: { chapter, unit }, units, beginMs, endMs }) as Sentence);
  return {
    table: { chapters: [{ units: 1000 }, { units: 10_000 }] },
    sentence: (i: number) => all[i] ?? null,
    at: (_: number, ms: number) => [...all].reverse().find((s) => s.beginMs <= ms) ?? all[0],
  } as unknown as Narration;
};

test('what was heard is one range of the text, from within a sentence to within another', () => {
  const n = narration([0, 0, 500, 0, 5000], [0, 500, 500, 5000, 10_000], [1, 0, 100, 10_000, 11_000]);
  expect(heardUnit(n, 0, 2500)).toBe(250);
  expect(heardText(n, 0, 2500, 10_500)).toEqual([{ from: 250, to: 1050, share: 1 }]);
  expect(heardText(n, 0, 3000, 3000)).toEqual([]);
});

test('text that nobody speaks is not listened to, but a heading or a picture belongs to it', () => {
  const near = narration([0, 0, 500, 0, 5000], [0, 600, 400, 5000, 9000]);
  expect(heardText(near, 0, 0, 9000)).toEqual([{ from: 0, to: 1000, share: 1 }]);
  const far = narration([0, 0, 500, 0, 5000], [1, 9000, 500, 5000, 10_000]);
  expect(heardText(far, 0, 0, 10_000)).toEqual([{ from: 0, to: 500, share: 0.5 }, { from: 10_000, to: 10_500, share: 0.5 }]);
});
