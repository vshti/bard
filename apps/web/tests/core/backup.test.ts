/** A backup taken back only adds: of each thing the later one stays. */
import { describe, expect, it, test } from 'vitest';
import { isKept, joined, joinedSettings, readBackup, restorePlan, toldOf, writeBackup, type Now } from '../../src/core/backup';
import { rootIdsOf } from '../../src/core/library/roots';
import { logText, parseLog, type MonthLog } from '../../src/core/stats/stretch';
import type { ProgressRecord } from '../../src/core/sync/records';
import { DEFAULT_SETTINGS } from '../../src/core/sync/settingsStore';

const T = (day: number): string => `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`;
const place = (at: string, ms: number, more: Partial<ProgressRecord> = {}): ProgressRecord =>
  ({ schemaVersion: 1, bookId: 'b', partFileId: 'f', partOffsetMs: ms, bookPositionMs: ms, speed: 1, finished: false, updatedAt: at, listenedAt: at, deviceId: 'd', deviceName: 'D', ...more }) as ProgressRecord;
const j = JSON.stringify;
const backup = (files: Record<string, string>) => ({ madeAt: T(9), device: 'Phone', files });
const now = (files: Record<string, string> = {}, more: Partial<Now> = {}): Now => ({ names: new Set(Object.keys(files)), texts: files, places: {}, ...more });

describe('the file', () => {
  it('is read as it was written, without what no backup holds', () => {
    const it = backup({ 'progress/b.json': '{}' });
    expect(readBackup(writeBackup(it))).toEqual(it);
    expect(readBackup(writeBackup(backup({ 'covers/x.jpg': 'x', 'library-index.json': '{}', 'fonts/x.gone': '' })))).toMatchObject({ files: {} });
    expect(['covers/a', 'library-index.json', 'fonts/a.gone', 'edit-covers/a-1.jpg', 'whatever.json'].map(isKept)).toEqual([false, false, false, true, true]);
  });
  it('is told from other files and from a later Bard’s', () => {
    for (const text of ['', 'x', 'null', '[]', '{}', j({ app: 'bard', kind: 'backup', v: 1, madeAt: 'x', files: {} }), j({ app: 'other', kind: 'backup', v: 1, madeAt: T(1), files: {} })]) expect(readBackup(text)).toBeNull();
    expect(readBackup(j({ app: 'bard', kind: 'backup', v: 2 }))).toBe('newer');
  });
});

describe('a place', () => {
  const name = 'progress/b.json';
  const [early, late] = [j(place(T(1), 100)), j(place(T(5), 50))];
  it('comes back when there is none, or an earlier one; a later one stays, also when it is nearer the start', () => {
    expect(joined(name, early, null)).toBe(early);
    expect(joined(name, late, early)).toBe(late);
    expect(joined(name, early, late)).toBeNull();
    expect(joined(name, early, early)).toBeNull();
  });
  it('reset since stays reset', () => {
    expect(joined(name, early, j(place(T(6), 0)))).toBeNull();
  });
  it('that waits for an answer counts as late as the latest of its places', () => {
    const waiting = j(place(T(1), 100, { pendingConflict: [{ listenedAt: T(7) }] as never }));
    expect(joined(name, late, waiting)).toBeNull();
  });
  it('of this device’s own goes to Drive when that lost it and it is later', () => {
    expect(joined(name, early, null, { here: place(T(5), 50) })).toBe(late);
    expect(joined(name, late, null, { here: place(T(1), 100) })).toBe(late);
  });
  it('that is damaged, another book’s, or would overwrite a later Bard’s, is left', () => {
    for (const bad of ['x', '{}', j(place(T(9), 1, { bookId: 'c' })), j({ ...place(T(9), 1), bookPositionMs: 'x' })]) expect(joined(name, bad, null)).toBeNull();
    expect(joined(name, late, j({ schemaVersion: 2 }))).toBeNull();
  });
});

test('bookmarks are joined, and one deleted since stays deleted', () => {
  const mark = (id: string, more = {}) => ({ id, bookPositionMs: 1, partFileId: 'f', partOffsetMs: 1, note: '', createdAt: T(1), updatedAt: T(1), ...more });
  const file = (...bookmarks: unknown[]) => j({ schemaVersion: 1, bookmarks });
  const got = joined('bookmarks/b.json', file(mark('gone'), mark('lost')), file(mark('gone', { deleted: true, updatedAt: T(3) }), mark('new')));
  const all = (JSON.parse(got!) as { bookmarks: Array<{ id: string; deleted?: boolean }> }).bookmarks;
  expect(all.map((b) => [b.id, !!b.deleted]).sort()).toEqual([['gone', true], ['lost', false], ['new', false]]);
  expect(joined('bookmarks/b.json', file(mark('a')), file(mark('a')))).toBeNull();
});

test('of edits the later of each field stays, and its picture comes only when it is the one used', () => {
  const file = (fields: object) => j({ schemaVersion: 1, bookId: 'b', ...fields });
  const kept = backup({
    'edits/b.json': file({ title: { at: T(1), value: 'Old' }, author: { at: T(4), value: 'A' }, cover: { at: T(1), value: 'b-1.jpg' } }),
    'edit-covers/b-1.jpg': 'one',
  });
  const there = file({ title: { at: T(3), value: 'New' } });
  const plan = restorePlan(kept, now({ 'edits/b.json': there }));
  expect([...plan.keys()]).toEqual(['edit-covers/b-1.jpg', 'edits/b.json']);
  expect(JSON.parse(plan.get('edits/b.json')!)).toMatchObject({ title: { value: 'New' }, author: { value: 'A' }, cover: { value: 'b-1.jpg' } });
  const other = file({ title: { at: T(5), value: 'New' }, author: { at: T(5), value: 'B' }, cover: { at: T(3), value: 'b-3.jpg' } });
  expect(restorePlan(kept, now({ 'edits/b.json': other }, { names: new Set(['edits/b.json', 'edit-covers/b-3.jpg']) })).size).toBe(0);
  // The record is there and the picture was lost.
  const same = kept.files['edits/b.json']!;
  expect([...restorePlan(kept, now({ 'edits/b.json': same })).keys()]).toEqual(['edit-covers/b-1.jpg']);
});

test('statistics are joined, without what was deleted since', () => {
  const facts = { b: { kind: 'a', length: 1000, title: 'B' } };
  const at = (day: number) => Date.parse(T(day)) / 1000;
  const row = (day: number) => ({ book: 'b', way: 'L', from: day, to: day + 60, at: at(day), secs: 60, speed: 1 }) as const;
  const name = 'stats/dev/2026-12.json';
  // Written by Bard's own code, so that the test knows nothing of how it looks.
  const log = (...days: number[]) => logText({ books: facts, rows: days.map(row) } as MonthLog);
  const rows = (text: string | undefined) => (parseLog(text!) as MonthLog).rows.map((r) => r.from);
  const kept = backup({ [name]: log(1, 4) });
  expect(rows(restorePlan(kept, now()).get(name))).toEqual([1, 4]);
  expect(rows(restorePlan(kept, now({ [name]: log(4, 6) })).get(name))).toEqual([1, 4, 6]);
  expect(restorePlan(kept, now({ [name]: log(1, 4, 6) })).size).toBe(0);
  const marks = j({ v: 1, goneBefore: Date.parse(T(2)), books: {} });
  expect(rows(restorePlan(kept, now({ 'stats-marks.json': marks })).get(name))).toEqual([4]);
});

test('a Hardcover status comes back without what it had still to send', () => {
  const link = { schemaVersion: 1, bookId: 'b', fields: { sending: { at: T(1), value: false }, todo: { at: T(1), value: { status: 2, user: 1 } } } };
  expect(JSON.parse(joined('hardcover/b.json', j(link), null)!)).toEqual({ ...link, fields: { sending: link.fields.sending } });
});

test('Up next: of each book the later word', () => {
  const file = (books: object) => j({ schemaVersion: 1, books });
  const got = joined('upNext.json', file({ a: { at: T(1), rank: 1 }, b: { at: T(5), rank: 2 }, c: { at: T(1), rank: 3 } }), file({ a: { at: T(2), rank: null }, b: { at: T(2), rank: 9 } }));
  expect(JSON.parse(got!)).toEqual({ schemaVersion: 1, books: { a: { at: T(2), rank: null }, b: { at: T(5), rank: 2 }, c: { at: T(1), rank: 3 } } });
  expect(joined('readings.json', file({ a: { at: T(5), past: [1] } }), file({ a: { at: T(2), past: [] } }))).toContain('[1]');
  expect(joined('upNext.json', file({ a: { at: T(1) } }), file({ a: { at: T(1) } }))).toBeNull();
});

test('the sound of a book: of each choice the later one', () => {
  const file = (books: object) => j({ schemaVersion: 1, books });
  const [old, now] = [
    file({ a: { listen: { at: T(1), to: 1.5 }, skipSilence: { at: T(4), to: true }, along: { at: T(1), to: 1 } }, b: { listen: { at: T(1), to: 2 } } }),
    file({ a: { listen: { at: T(3), to: 1.2 }, skipSilence: { at: T(2), to: false } } }),
  ];
  const got = joined('sound.json', old, now);
  expect(JSON.parse(got!).books).toEqual({ a: { listen: { at: T(3), to: 1.2 }, skipSilence: { at: T(4), to: true }, along: { at: T(1), to: 1 } }, b: { listen: { at: T(1), to: 2 } } });
  expect(joined('sound.json', old, got)).toBeNull();
  expect(joined('sound.json', old, null)).not.toBeNull();
  expect(toldOf(['sound.json'])).toEqual(['Sound settings of single books']);
});

test('openings and credits: of each length the later one', () => {
  const file = (books: object) => j({ schemaVersion: 1, books });
  const got = joined('edges.json', file({ s: { openingMs: { at: T(3), to: 9 }, creditsMs: { at: T(1), to: 5 } } }), file({ s: { openingMs: { at: T(2), to: 7 } } }));
  expect(JSON.parse(got!).books).toEqual({ s: { openingMs: { at: T(3), to: 9 }, creditsMs: { at: T(1), to: 5 } } });
  expect(toldOf(['edges.json'])).toEqual(['Openings and credits to skip']);
});

test('fonts and files this Bard doesn’t know come back only where there is none, and no font that was removed', () => {
  const kept = backup({ 'fonts/x.json': 'X', 'fonts/y.json': 'Y', 'later.json': 'L' });
  expect([...restorePlan(kept, now()).keys()]).toEqual(['fonts/x.json', 'fonts/y.json', 'later.json']);
  expect([...restorePlan(kept, now({ 'later.json': 'other' }, { names: new Set(['later.json', 'fonts/x.gone', 'fonts/y.json']) })).keys()]).toEqual([]);
});

test('settings: a choice made now stays, and the folders are added', () => {
  const kept = j({ ...DEFAULT_SETTINGS, skipBackMs: 5000, skipForwardMs: 60_000, libraryRootId: 'one', libraryRootIds: ['one', 'two'] });
  const next = joinedSettings(kept, { ...DEFAULT_SETTINGS, skipBackMs: 45_000, libraryRootId: 'three' })!;
  expect([next.skipBackMs, next.skipForwardMs]).toEqual([45_000, 60_000]);
  expect(rootIdsOf(next)).toEqual(['three', 'one', 'two']);
  expect(joinedSettings(kept, next)).toBeNull();
  expect(joinedSettings('x', DEFAULT_SETTINGS)).toBeNull();
});

test('taken back twice, the second time changes nothing', () => {
  const kept = backup({ 'progress/b.json': j(place(T(1), 1)), 'hidden.json': j({ schemaVersion: 1, books: { b: { at: T(1), hidden: true } } }), 'overrides.json': j({ schemaVersion: 1, split: ['s'], merge: [] }) });
  const plan = restorePlan(kept, now());
  expect(plan.has('progress/b.json') && plan.has('overrides.json')).toBe(true);
  expect(restorePlan(kept, now(Object.fromEntries(plan))).size).toBe(0);
});

test('says what they are', () => {
  expect(toldOf(['progress/a.json', 'progress/b.json', 'edits/a.json', 'edits/a!details.json', 'edit-covers/a-12.jpg', 'edits/a!wide.json', 'stats/x/2026-12.json', 'fonts/x.json', 'settings.json'])).toEqual([
    'Your place in 2 books',
    'Your edits to 1 book',
    'Statistics',
    '1 font file',
    'Settings and library folders',
  ]);
});
