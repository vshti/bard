import { expect, test } from 'vitest';
import { changeEdges, edgesIdOf, edgesOf, mergeEdges, NO_EDGES, parseEdges, playedPart, PLAYS_ALL } from '../../../src/core/library/edges';
import type { Library } from '../../../src/core/types';

const at = (s: number): Date => new Date(Date.UTC(2026, 11, 31, 0, 0, s));
const library = {
  books: { one: { id: 'one', seriesId: 's' }, two: { id: 'two', seriesId: 's' }, alone: { id: 'alone', seriesId: null }, text: { id: 'text', seriesId: 's', epub: {} } },
  series: { s: { id: 's' } },
} as unknown as Library;

test('what is set in one book of a series counts for all its audiobooks, and for no ebook', () => {
  expect(['one', 'two', 'alone', 'text', 'gone'].map((id) => edgesIdOf(library, id))).toEqual(['s', 's', 'alone', null, null]);
  const all = changeEdges(NO_EDGES, 's', { openingMs: 34_000.4 }, at(0));
  expect(edgesOf(all, library, 'two')).toEqual({ openingMs: 34_000, creditsMs: 0 });
  expect(edgesOf(all, library, 'alone')).toEqual(PLAYS_ALL);
  expect(edgesOf(all, library, 'text')).toEqual(PLAYS_ALL);
});

test('two devices set one length each, and both stay; of the same one the later counts', () => {
  const a = changeEdges(NO_EDGES, 's', { openingMs: 1000 }, at(5));
  const b = changeEdges(changeEdges(NO_EDGES, 's', { creditsMs: 2000 }, at(1)), 's', { openingMs: 9000 }, at(2));
  expect(edgesOf(mergeEdges(a, b), library, 'one')).toEqual({ openingMs: 1000, creditsMs: 2000 });
  expect(mergeEdges(a, b)).toEqual(mergeEdges(b, a));
  const off = changeEdges(a, 's', { openingMs: 0 }, at(0)); // a slow clock
  expect(edgesOf(mergeEdges(a, off), library, 'one').openingMs).toBe(0);
});

test('reads its own text, drops what is malformed, and leaves a newer one alone', () => {
  const good = changeEdges(NO_EDGES, 's', { openingMs: 1000, creditsMs: 2000 }, at(0));
  expect(parseEdges(JSON.stringify(good))).toEqual(good);
  const when = at(0).toISOString();
  expect(parseEdges(JSON.stringify({ schemaVersion: 1, books: { a: { openingMs: { at: when, to: -1 }, creditsMs: { at: when, to: 9e9 } }, b: null } }))).toEqual(NO_EDGES);
  expect([parseEdges('{"schemaVersion":2}'), parseEdges('nonsense'), parseEdges('null')]).toEqual(['newer', null, null]);
});

test('the part that plays: nothing is left out where the lengths are guessed, or of a book that is hardly longer', () => {
  const edges = { openingMs: 30_000, creditsMs: 60_000 };
  const parts = (...ms: number[]) => ms.map((durationMs, i) => ({ fileId: `${i}`, durationMs }));
  expect(playedPart(edges, { parts: parts(600_000, 600_000), read: true })).toEqual({ fromMs: 30_000, toMs: 1_140_000 });
  expect(playedPart(edges, { parts: parts(600_000, 600_000), read: false })).toEqual({ fromMs: 30_000, toMs: null });
  expect(playedPart(edges, { parts: parts(20_000, 900_000), read: false })).toEqual({ fromMs: null, toMs: null });
  expect(playedPart(edges, { parts: parts(80_000), read: true })).toEqual({ fromMs: null, toMs: null });
  expect(playedPart(PLAYS_ALL, { parts: parts(600_000), read: true })).toEqual({ fromMs: null, toMs: null });
});
