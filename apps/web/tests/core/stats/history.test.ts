/** The list of what was listened to and read lately: a jump begins a new line, a pause or a small skip doesn't. */
import { expect, test } from 'vitest';
import { historyOf, placeOfUnit } from '../../../src/core/stats/history';
import type { Listed } from '../../../src/core/stats/sums';
import { twoChapters } from '../../fakes/narration';

const heard = (from: number, to: number, at: number, more: Partial<Listed> = {}): Listed => ({ book: 'b', way: 'L', from, to, at, secs: to - from, speed: 1, device: 'd', ...more });
const lines = (list: Listed[], kind: 'a' | 't' = 'a') => historyOf(list, 'b', kind).map((p) => [p.from, p.to, p.at, p.secs]);

test('newest first, only of this book', () => {
  expect(lines([heard(0, 100, 1000), heard(0, 50, 2000, { book: 'other' }), heard(500, 700, 5000)])).toEqual([[500, 700, 5000, 200], [0, 100, 1000, 100]]);
});

test('pieces, short pauses and small skips are one line', () => {
  expect(lines([heard(0, 60, 1000), heard(60, 120, 1060), heard(110, 170, 1200), heard(200, 260, 1262)])).toEqual([[0, 260, 1000, 240]]);
});

test('a jump begins a new line, forward and back', () => {
  expect(lines([heard(0, 60, 1000), heard(900, 960, 1062), heard(60, 120, 1124)])).toEqual([[60, 120, 1124, 60], [900, 960, 1062, 60], [0, 60, 1000, 60]]);
});

test('so does another device, another way and a long pause', () => {
  expect(lines([heard(0, 60, 1000), heard(60, 120, 1062, { device: 'e' }), heard(120, 180, 1124, { way: 'R', device: 'e' }), heard(180, 240, 9000, { way: 'R', device: 'e' })])).toHaveLength(4);
});

test('a moment on the way to somewhere is no line', () => {
  expect(lines([heard(0, 60, 1000), heard(900, 905, 1062), heard(2000, 2060, 1070)])).toEqual([[2000, 2060, 1070, 60], [0, 60, 1000, 60]]);
});

test('of an ebook the units of its text count, a page is no jump', () => {
  expect(lines([heard(0, 1500, 1000, { secs: 60 }), heard(2900, 4000, 1062, { secs: 60 }), heard(9000, 9900, 1130, { secs: 60 })], 't')).toEqual([[9000, 9900, 1130, 60], [0, 4000, 1000, 120]]);
});

test('no more than a hundred', () => {
  expect(lines(Array.from({ length: 150 }, (_, i) => heard(0, 60, i * 10_000)))).toHaveLength(100);
});

test('a place in the text of a narrated ebook is the sentence that covers it', () => {
  const n = twoChapters();
  const [second, first] = [n.placeOf(n.sentence(1)!), n.placeOf(n.sentence(0)!)];
  expect(placeOfUnit(n, 2050)).toEqual(second);
  expect(placeOfUnit(n, 2099)).toEqual(second);
  expect(placeOfUnit(n, 700)).toEqual(first); // the foreword, which nobody speaks
  expect(placeOfUnit(n, 12_500)).toEqual(n.placeOf(n.sentence(199)!)); // of a longer version of the book
});
