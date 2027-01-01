// @vitest-environment jsdom
import { expect, it } from 'vitest';
import type { IndexEntry } from '../../src/core/library/index';
import type { ProgressRecord } from '../../src/core/sync/records';
import type { Book } from '../../src/core/types';
import { knownUpTo, split, whereText } from '../../src/ui/insideBooks';

const book = { id: 'b', title: 'b', parts: [{ fileId: 'b1' }] } as unknown as Book;
const entry = { bookId: 'b', partsKey: '', meta: { title: '' }, parts: [{ fileId: 'b1', durationMs: 7_200_000 }], chapters: [] } as unknown as IndexEntry;
const record = (ms: number, finished = false) => ({ bookId: 'b', partFileId: 'b1', partOffsetMs: ms, bookPositionMs: ms, finished }) as unknown as ProgressRecord;
const hit = (ms: number) => ({ before: '', match: 'x', after: '', chapter: 'Two', place: { bookPositionMs: ms } });
const upTo = (r?: ProgressRecord, wasRead = false) => split({ bookId: 'b', hits: [hit(1000), hit(3_600_000)] }, knownUpTo(book, entry, r, wasRead)).known.length;

it('shows what is behind the listener, and covers what comes', () => {
  expect([upTo(), upTo(record(60_000)), upTo(record(60_000, true)), upTo(undefined, true)]).toEqual([0, 1, 2, 2]);
});

it('says where a place is', () => {
  expect(whereText(hit(3_600_000))).toBe('Two, 1:00:00');
  expect(whereText({ ...hit(5), share: 0.426 })).toBe('Two, 42%');
});
