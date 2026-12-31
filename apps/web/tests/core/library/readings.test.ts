import { expect, test } from 'vitest';
import { addReading, dropReading, forgetReadings, mergeReadings, NO_READINGS, parseReadings, readingUntil, type PastReading } from '../../../src/core/library/readings';
import { NEVER_LISTENED } from '../../../src/core/sync/records';

const now = (day: number) => new Date(Date.UTC(2026, 2, day));
const sec = (day: number) => now(day).getTime() / 1000;
const past = (until: number): PastReading => ({ from: null, to: sec(until), since: 0, until: now(until).getTime() });

test('they are added, taken back and forgotten, and what was changed later counts', () => {
  const one = addReading(NO_READINGS, 'b', past(2), now(2));
  const two = addReading(one, 'b', past(5), now(5));
  expect(two.books.b!.past.map((p) => p.to)).toEqual([sec(2), sec(5)]);
  expect(dropReading(two, 'b', now(5).getTime(), now(5)).books.b!.past).toEqual(one.books.b!.past);
  expect(dropReading(two, 'b', 1, now(6))).toBe(two);
  const gone = forgetReadings(two, null, now(1)); // a slow clock
  expect(gone.books.b!.past).toEqual([]);
  expect(mergeReadings(two, gone)).toEqual(gone);
  expect(mergeReadings(gone, two)).toEqual(gone);
  expect(forgetReadings(gone, ['b', 'c'], now(9))).toBe(gone);
});

test('what is stored is read back, and what is malformed is dropped', () => {
  const all = addReading(NO_READINGS, 'b', past(2), now(2));
  expect(parseReadings(JSON.stringify(all))).toEqual(all);
  expect(parseReadings('{"schemaVersion":2}')).toBe('newer');
  expect([parseReadings('x'), parseReadings('null'), parseReadings('{"schemaVersion":1}')]).toEqual([null, null, null]);
  const odd = { schemaVersion: 1, books: { a: { at: 'x', past: [] }, b: { at: now(1).toISOString(), past: [null, { since: 0 }, { from: 'x', to: 5, since: 0, until: 9 }] } } };
  expect(parseReadings(JSON.stringify(odd))).toEqual({ schemaVersion: 1, books: { b: { at: now(1).toISOString(), past: [{ from: null, to: 5, since: 0, until: 9 }] } } });
});

const known = { since: 0, list: [{ from: 0, at: sec(1) }, { from: 500, at: sec(3) }], finished: [sec(4)], length: 1000, listenedAt: now(4).toISOString() };
const until = now(20).getTime();

test('a reading goes from the first time at its start to the day it was finished', () => {
  expect(readingUntil(until, known)).toEqual({ from: sec(1), to: sec(4), since: 0, until });
  // Only what is of this round.
  expect(readingUntil(until, { ...known, since: now(2).getTime(), finished: [sec(1), sec(4), sec(6)] })).toMatchObject({ from: null, to: sec(6) });
});

test('without that, the days of its status or the last listening say it, or nobody', () => {
  const none = { ...known, list: [], finished: [] };
  expect(readingUntil(until, none)).toMatchObject({ from: null, to: sec(4) });
  const said = readingUntil(until, { ...none, startedOn: '2026-03-02', finishedOn: '2026-03-08' });
  expect([said.from, said.to].map((s) => new Date(s! * 1000).getDate())).toEqual([2, 8]);
  expect(readingUntil(until, { ...none, listenedAt: NEVER_LISTENED })).toMatchObject({ from: null, to: null });
  expect(readingUntil(until, { ...none, startedOn: '2026-03-09' })).toMatchObject({ from: null, to: sec(4) });
});
