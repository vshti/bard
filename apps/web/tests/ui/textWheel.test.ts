import { expect, it } from 'vitest';
import { breakRows, WheelRows, type WheelText } from '../../src/ui/textWheel';

const fits = (row: string): boolean => row.length <= 12;
const textOf = (...lines: string[]): WheelText => ({ has: (i) => i in lines, words: (i) => lines[i]! });

it('breaks at spaces, and leaves a word that is too long whole', () => {
  expect(breakRows('one two three four', fits)).toEqual(['one two', 'three four']);
  expect(breakRows('an incomprehensibility  then', fits)).toEqual(['an', 'incomprehensibility', 'then']);
  expect(breakRows('  ', fits)).toEqual([]);
});

it('goes down the rows of a sentence as it is read', () => {
  const rows = new WheelRows(textOf('first', 'one two three four', 'last'), fits);
  const { at, fresh } = rows.find(1, 0)!;
  expect(fresh).toBe(true);
  expect(rows.row(at)?.text).toBe('one two');
  expect(rows.find(1, 0.3)?.at).toBe(at);
  expect(rows.find(1, 0.6)).toEqual({ at: at + 1, fresh: false });
  expect(rows.find(1, 1)?.at).toBe(at + 1);
});

it('has the lines before and after, up to the ends of the book', () => {
  const rows = new WheelRows(textOf('first', 'one two three four', 'last'), fits);
  const { at } = rows.find(1, 0)!;
  expect([-2, -1, 0, 1, 2, 3].map((by) => rows.row(at + by)?.text ?? null)).toEqual([null, 'first', 'one two', 'three four', 'last', null]);
  // Still on the row it had.
  expect(rows.find(0, 0)).toEqual({ at: at - 1, fresh: false });
  expect(rows.find(2, 1)).toEqual({ at: at + 2, fresh: false });
});

it('starts anew for a place far away', () => {
  const rows = new WheelRows(textOf(...Array.from({ length: 200 }, (_, i) => `line ${i}`)), fits);
  rows.find(5, 0);
  expect(rows.find(30, 0)?.fresh).toBe(false);
  const { at, fresh } = rows.find(150, 0)!;
  expect(fresh).toBe(true);
  expect(rows.row(at)?.text).toBe('line 150');
  expect(rows.row(at - 1)?.text).toBe('line 149');
});

it('waits for words that are on their way, and keeps its place', () => {
  const here = new Map([[5, 'five'], [6, 'six']]);
  const rows = new WheelRows({ has: (i) => i >= 0 && i < 10, words: (i) => here.get(i) ?? null }, fits);
  const { at } = rows.find(5, 0)!;
  expect([rows.row(at - 1), rows.row(at + 1)?.text, rows.row(at + 2)]).toEqual([null, 'six', null]);
  expect(rows.find(8, 0)).toBeNull();
  for (const i of [4, 7, 8]) here.set(i, `line ${i}`);
  expect(rows.row(at - 1)?.text).toBe('line 4');
  expect(rows.find(8, 0)).toEqual({ at: at + 3, fresh: false });
});
