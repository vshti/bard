/** Plan 5: finding a book, and what Bard writes on the reader's shelf. */
import { beforeEach, describe, expect, test } from 'vitest';
import { editionOf, editionsOf, imageOf, likelyEdition, searchBooks, slugOf } from '../../../src/core/hardcover/catalog';
import { createAsk, type Ask } from '../../../src/core/hardcover/client';
import { findEntry, measured, putProgress, putShelf, shelfOf } from '../../../src/core/hardcover/readerShelf';
import { PAUSED, READ, READING, WANT, type Edition, type Match } from '../../../src/core/hardcover/types';
import { FakeHardcover } from '../../../src/dev/fakeHardcover';

let site: FakeHardcover;
let ask: Ask;
const audio: Edition = { id: 1012, format: 'audio', seconds: 36_000 };
const match: Match = { id: 101, title: 'The Lantern Road', edition: audio };
const writes = (): string[] => site.asked.splice(0).filter((a) => a !== 'BardEntry');
const reads = () => site.entries[0]!.user_book_reads;

beforeEach(() => {
  site = new FakeHardcover();
  site.grant();
  ask = createAsk({ fetchFn: site.fetch, access: { token: async () => site.access, refused: async () => false } });
});

describe('finding', () => {
  test('books by words, and their versions', async () => {
    expect(await searchBooks(ask, 'lantern')).toEqual([{ id: 101, title: 'The Lantern Road', author: 'Ada Demo', year: 2021, slug: 'the-lantern-road', hasAudio: true, hasEbook: true }]);
    expect(await searchBooks(ask, 'zzz')).toEqual([]);
    expect(await editionsOf(ask, 101)).toMatchObject([{ id: 1011, format: 'physical', pages: 320 }, { id: 1012, format: 'audio', seconds: 36_000, publisher: 'Demo Audio' }, { id: 1013, format: 'ebook' }]);
  });

  test('takes pictures and addresses from Hardcover alone', () => {
    expect(imageOf({ url: 'https://assets.hardcover.app/a.jpg' })).toBe('https://assets.hardcover.app/a.jpg');
    for (const url of ['http://assets.hardcover.app/a.jpg', 'https://hardcover.app.evil.example/a', 'javascript:alert(1)', 5]) expect(imageOf({ url })).toBeUndefined();
    expect(slugOf('a-b_c')).toBe('a-b_c');
    expect(slugOf('../x')).toBeUndefined();
    expect(editionOf({ title: 'no id' })).toBeNull();
  });

  test('proposes the version of the same kind and length', () => {
    const e = (id: number, format: Edition['format'], seconds?: number): Edition => ({ id, format, ...(seconds ? { seconds } : {}) });
    const all = [e(1, 'physical'), e(2, 'audio', 50_000), e(3, 'audio', 36_100), e(4, 'audio', 36_000), e(5, 'ebook')];
    expect(likelyEdition(all, { isAudio: true, seconds: 36_000 })?.id).toBe(3); // the more used of two that fit
    expect(likelyEdition(all, { isAudio: true, seconds: 45_000 })?.id).toBe(2);
    expect(likelyEdition(all, { isAudio: false })?.id).toBe(5);
    expect(likelyEdition([e(1, 'physical')], { isAudio: true })).toBeNull();
  });
});

describe('a status', () => {
  test('puts a new book on the shelf with its version and day', async () => {
    const entry = await putShelf(ask, 7, match, { status: READING, startedOn: '2026-12-20' });
    expect(entry.status).toBe(READING);
    expect(site.entries).toMatchObject([{ book_id: 101, status_id: READING, edition_id: 1012 }]);
    expect(reads()).toMatchObject([{ started_at: '2026-12-20', finished_at: null, edition_id: 1012 }]);
  });

  test('takes the stars, and changes them later without a new reading', async () => {
    await putShelf(ask, 7, match, { status: READ, finishedOn: '2026-12-30', rating: 4.5 });
    expect(site.entries).toMatchObject([{ status_id: READ, rating: 4.5 }]);
    const entry = await putShelf(ask, 7, match, { status: READ, finishedOn: '2026-12-30', rating: 3 });
    expect(shelfOf(entry)).toEqual({ status: READ, finishedOn: '2026-12-30', rating: 3 });
    expect(reads()).toHaveLength(1);
    await putShelf(ask, 7, match, { status: READ, finishedOn: '2026-12-30' });
    expect(site.entries[0]!.rating).toBe(3); // no word of stars leaves them
  });

  test('sent twice does nothing the second time', async () => {
    for (const shelf of [{ status: WANT }, { status: READING, startedOn: '2026-12-20' }, { status: READ, startedOn: '2026-12-20', finishedOn: '2026-12-29' }, { status: PAUSED }] as const) {
      await putShelf(ask, 7, match, shelf);
      writes();
      await putShelf(ask, 7, match, shelf);
      expect(writes()).toEqual([]);
    }
  });

  test('read ends the reading that goes on, with both days', async () => {
    await putShelf(ask, 7, match, { status: READING, startedOn: '2026-12-20' });
    const entry = await putShelf(ask, 7, match, { status: READ, startedOn: '2026-12-19', finishedOn: '2026-12-29' });
    expect(reads()).toHaveLength(1);
    expect(shelfOf(entry)).toEqual({ status: READ, startedOn: '2026-12-19', finishedOn: '2026-12-29' });
  });

  test('reading again is a new reading, and leaves the old one', async () => {
    await putShelf(ask, 7, match, { status: READ, finishedOn: '2025-01-01' });
    await putShelf(ask, 7, match, { status: READING, startedOn: '2026-12-20' });
    expect(reads()).toMatchObject([{ finished_at: '2025-01-01' }, { started_at: '2026-12-20', finished_at: null }]);
  });

  test('a guessed day fills a gap, and never replaces one that is there', async () => {
    await putShelf(ask, 7, match, { status: READING, startedOn: '2026-12-01' });
    await putShelf(ask, 7, match, { status: READING, startedOn: '2026-12-30', guessed: ['startedOn'] });
    expect(reads()).toMatchObject([{ started_at: '2026-12-01' }]);
    await putShelf(ask, 7, match, { status: READ, finishedOn: '2026-12-30', guessed: ['finishedOn'] });
    expect(reads()).toMatchObject([{ started_at: '2026-12-01', finished_at: '2026-12-30' }]);
    await putShelf(ask, 7, match, { status: READ, finishedOn: '2026-12-31', guessed: ['finishedOn'] });
    expect(reads()).toMatchObject([{ finished_at: '2026-12-30' }]);
    await putShelf(ask, 7, match, { status: READ, finishedOn: '2026-12-29' });
    expect(reads()).toMatchObject([{ finished_at: '2026-12-29' }]);
  });

  test('a refusal is an error', async () => {
    site.answers.set('BardAdd', () => new Response(JSON.stringify({ data: { insert_user_book: { error: 'no such book' } } })));
    await expect(putShelf(ask, 7, match, { status: WANT })).rejects.toMatchObject({ why: 'refused' });
  });
});

describe('progress', () => {
  test('in the measure of the version, and never its end', () => {
    expect(measured({ fraction: 0.5, seconds: 10 }, audio)).toEqual({ progress_seconds: 18_000 });
    expect(measured({ fraction: 1 }, audio)).toEqual({ progress_seconds: 35_999 });
    expect(measured({ fraction: 0.5 }, { format: 'ebook', pages: 301 })).toEqual({ progress_pages: 151 });
    expect(measured({ fraction: 0.5, seconds: 99.9 }, null)).toEqual({ progress_seconds: 99 });
    expect(measured({ fraction: 0.5 }, { format: 'ebook' })).toBeNull();
  });

  test('goes to the reading that goes on', async () => {
    await putShelf(ask, 7, match, { status: READING });
    expect((await putProgress(ask, 7, match, { fraction: 0.25 })).result).toBe('sent');
    expect(reads()[0]!.progress_seconds).toBe(9000);
    writes();
    await putProgress(ask, 7, match, { fraction: 0.25 });
    expect(writes()).toEqual([]);
  });

  test('takes nothing back, unless the reader says so', async () => {
    await putShelf(ask, 7, match, { status: READING });
    await putProgress(ask, 7, match, { fraction: 0.5 });
    expect((await putProgress(ask, 7, match, { fraction: 0.2 })).result).toBe('behind');
    expect(reads()[0]!.progress_seconds).toBe(18_000);
    expect((await putProgress(ask, 7, match, { fraction: 0.2 }, true)).result).toBe('sent');
    expect(reads()[0]!.progress_seconds).toBe(7200);
  });

  test('compares parts of the whole when the version is another one', async () => {
    const paper: Match = { ...match, edition: { id: 1011, format: 'physical', pages: 320 } };
    await putShelf(ask, 7, paper, { status: READING });
    await putProgress(ask, 7, paper, { fraction: 0.8 });
    expect((await putProgress(ask, 7, match, { fraction: 0.05 })).result).toBe('behind');
    expect(reads()[0]).toMatchObject({ edition_id: 1011, progress_pages: 256 });
    expect((await putProgress(ask, 7, match, { fraction: 0.9 })).result).toBe('sent');
    expect(reads()[0]).toMatchObject({ edition_id: 1012, progress_seconds: 32_400 });
  });

  test('goes to a book that is read there without a reading', async () => {
    await putShelf(ask, 7, match, { status: READING });
    site.entries[0]!.user_book_reads = [];
    expect((await putProgress(ask, 7, match, { fraction: 0.5 })).result).toBe('sent');
    expect(reads()).toMatchObject([{ progress_seconds: 18_000 }]);
  });

  test('starts no reading and touches no finished one', async () => {
    expect((await putProgress(ask, 7, match, { fraction: 0.5 })).result).toBe('elsewhere');
    await putShelf(ask, 7, match, { status: READ, finishedOn: '2026-12-01' });
    writes();
    expect((await putProgress(ask, 7, match, { fraction: 0.5 })).result).toBe('elsewhere');
    expect(writes()).toEqual([]);
    expect((await findEntry(ask, 7, 101))?.status).toBe(READ);
  });
});
