/**
 * Sync record shapes and bookmark merging (plan Task 8).
 */
import { expect, test } from 'vitest';
import { mergeBookmarks, sortEntries, type Bookmark } from '../../../src/core/sync/records';

const bm = (id: string, posMs: number, extra: Partial<Bookmark> = {}): Bookmark => ({
  id,
  bookPositionMs: posMs,
  createdAt: '2026-12-20T10:00:00.000Z',
  ...extra,
});

test('mergeBookmarks: unions the two lists sorted by position', () => {
  const merged = mergeBookmarks([bm('b1', 1000)], [bm('b2', 500)]);
  expect(merged.map((b) => b.id)).toEqual(['b2', 'b1']);
  expect(merged.map((b) => b.bookPositionMs)).toEqual([500, 1000]);
});

test('mergeBookmarks: the deleted tombstone wins, in either order', () => {
  const tombstoned = bm('x', 100, { deleted: true });
  const live = bm('x', 100);
  expect(mergeBookmarks([tombstoned], [live])).toEqual([tombstoned]);
  expect(mergeBookmarks([live], [tombstoned])).toEqual([tombstoned]);
});

test('mergeBookmarks: duplicate live ids keep the newer createdAt', () => {
  const older = bm('x', 100, { createdAt: '2026-12-20T09:00:00.000Z', note: 'old' });
  const newer = bm('x', 100, { createdAt: '2026-12-20T11:00:00.000Z', note: 'new' });
  expect(mergeBookmarks([older], [newer])).toEqual([newer]);
  expect(mergeBookmarks([newer], [older])).toEqual([newer]);
});

test('mergeBookmarks: the file and time in it stay, whichever copy has them (plan 1.6.1)', () => {
  const place = { partFileId: 'f2', partOffsetMs: 40 };
  const whole = bm('x', 100, place);
  const later = '2026-12-20T11:00:00.000Z';
  const bare = bm('x', 100, { createdAt: later, note: 'older Bard' });
  for (const merged of [mergeBookmarks([whole], [bare]), mergeBookmarks([bare], [whole])])
    expect(merged).toEqual([{ ...bare, ...place }]);
  const gone = bm('x', 100, { deleted: true });
  expect(mergeBookmarks([whole], [gone])[0]).toMatchObject({ deleted: true, ...place });
  expect(mergeBookmarks([bare], [bare])[0]).not.toHaveProperty('partFileId');
});

test('mergeBookmarks: empty inputs', () => {
  expect(mergeBookmarks([], [])).toEqual([]);
  expect(mergeBookmarks([bm('a', 5)], [])).toEqual([bm('a', 5)]);
});
test('sortEntries: newest listening first, by parsed time (not string order)', () => {
  const e = (listenedAt: string, deviceId: string) => ({
    bookPositionMs: 0,
    partFileId: 'p',
    partOffsetMs: 0,
    deviceId,
    deviceName: deviceId,
    listenedAt,
  });
  // Same instant in two offsets: string order would put "+02:00" first.
  const sorted = sortEntries([
    e('2026-12-20T10:00:00+02:00', 'a'), // 08:00Z
    e('2026-12-20T09:00:00Z', 'b'),
    e('2026-12-20T08:30:00Z', 'c'),
  ]);
  expect(sorted.map((x) => x.deviceId)).toEqual(['b', 'c', 'a']);
});

test('sortEntries: an unreadable date is the oldest and never disturbs the rest', () => {
  const at = (listenedAt: string) => ({ listenedAt });
  const sorted = sortEntries([
    at('2026-12-20T08:00:00Z'),
    at('not a date'),
    at('2026-12-20T10:00:00Z'),
    at(''),
    at('2026-12-20T09:00:00Z'),
  ]);
  expect(sorted.map((x) => x.listenedAt)).toEqual([
    '2026-12-20T10:00:00Z',
    '2026-12-20T09:00:00Z',
    '2026-12-20T08:00:00Z',
    'not a date',
    '',
  ]);
});

/** Plan 4.2 Task 7: names and pins change after the bookmark was made. */
test('mergeBookmarks: the later change wins, in either order; without one, as before', () => {
  const made = bm('b1', 0, { name: 'Map' });
  const renamed = { ...made, name: 'The coast', changedAt: '2026-12-28T10:00:00.000Z' };
  const pinned = { ...renamed, pinned: true, changedAt: '2026-12-28T11:00:00.000Z' };
  for (const [x, y] of [[made, renamed], [renamed, made]] as const) expect(mergeBookmarks([x], [y])).toEqual([renamed]);
  for (const [x, y] of [[pinned, renamed], [renamed, pinned]] as const) expect(mergeBookmarks([x], [y])).toEqual([pinned]);
});

test('mergeBookmarks: an older Bard, which knows no changedAt, loses no name and its deletion counts', () => {
  const pinned = bm('b1', 0, { name: 'Map', pinned: true, changedAt: '2026-12-28T11:00:00.000Z' });
  // It adds one of its own and writes the whole list back.
  expect(mergeBookmarks([pinned], [pinned, bm('b2', 5)])).toEqual([pinned, bm('b2', 5)]);
  const deleted = { ...bm('b1', 0), deleted: true };
  expect(mergeBookmarks([pinned], [deleted])[0]).toMatchObject({ deleted: true });
  expect(mergeBookmarks([deleted], [pinned])[0]).toMatchObject({ deleted: true });
});
