import { expect, test } from 'vitest';
import { guessOf, isGone, joinMarks, NO_MARKS, parseMarks, roundOf, type Marks } from '../../../src/core/stats/marks';

const marks = (books: Marks['books'], goneBefore = 0): Marks => ({ v: 1, goneBefore, books });
const guess = { listened: 60, read: 40 };

test('the last word counts, whichever device joins', () => {
  const a = marks({ b: { guess: { is: guess, set: 5 }, round: { is: 9, set: 9 } } });
  const b = marks({ b: { guess: { is: null, set: 7 }, goneBefore: 3 } }, 2);
  const joined = marks({ b: { goneBefore: 3, round: { is: 9, set: 9 }, guess: { is: null, set: 7 } } }, 2);
  expect(joinMarks(a, b)).toEqual(joined);
  expect(joinMarks(b, a)).toEqual(joined);
});

test('deleting takes what was before it, of one book or of all', () => {
  const m = marks({ b: { goneBefore: 5000 } }, 2000);
  expect([1, 4, 5].map((at) => isGone(m, { book: 'b', at }))).toEqual([true, true, false]);
  expect([1, 4].map((at) => isGone(m, { book: 'c', at }))).toEqual([true, false]);
});

test('an estimate from before a reset or a deletion says nothing any more', () => {
  expect(guessOf(marks({ b: { guess: { is: guess, set: 5 } } }), 'b')).toEqual(guess);
  expect(guessOf(marks({ b: { guess: { is: guess, set: 5 }, round: { is: 6, set: 6 } } }), 'b')).toBeNull();
  expect(guessOf(marks({ b: { guess: { is: guess, set: 5 } } }, 6), 'b')).toBeNull();
  expect(roundOf(NO_MARKS, 'b')).toBe(0);
});

test('what makes no sense is left out', () => {
  expect(parseMarks(null)).toBeNull();
  expect(parseMarks({ v: 2 })).toBe('newer');
  expect(parseMarks({ v: 1, books: { b: { guess: { is: { listened: 90, read: 40 }, set: 1 } }, c: null, d: { goneBefore: 4 } } })).toEqual(marks({ d: { goneBefore: 4 } }));
});
