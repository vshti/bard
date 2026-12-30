/** A place is an audio file and a time within it (design 2026-12-22, place by file). */
import { describe, expect, it, test } from 'vitest';
import { Timeline } from '../../../src/core/timeline';
import { bookMsAt, bookMsOf, equalPlace, findPlace, partsOfEntry, placeDistance, samePlace, type BookParts, type Place } from '../../../src/core/sync/place';

const MIN = 60_000;
const files = (...mins: Array<[string, number]>) => mins.map(([fileId, m]) => ({ fileId, durationMs: m * MIN }));
const HOURS = files(['f1', 60], ['f2', 60], ['f3', 60]);
const read = (parts = HOURS): BookParts => ({ parts, read: true });
const guessed = (parts = HOURS): BookParts => ({ parts, read: false });
/** `book` is on purpose any time: it must not matter while the file is known. */
const at = (partFileId: string, min: number, book = 0): Place => ({ partFileId, partOffsetMs: min * MIN, bookPositionMs: book * MIN });

describe('findPlace', () => {
  test('the file decides, wherever it is in the book', () => {
    expect(findPlace(at('f3', 10, 70), HOURS)).toEqual({ partIndex: 2, offsetMs: 10 * MIN, gone: false });
    expect(findPlace(at('f3', 10, 70), HOURS.slice(1))).toEqual({ partIndex: 1, offsetMs: 10 * MIN, gone: false });
  });
  test('an offset past the stored length is kept: that length can be a guess', () => {
    expect(findPlace(at('f1', 75), HOURS)).toEqual({ partIndex: 0, offsetMs: 75 * MIN, gone: false });
  });
  test('a file that is gone, or not known: the time in the book, as the timeline finds it', () => {
    const timeline = new Timeline(HOURS, []);
    for (const min of [0, 59, 60, 61, 130, 180, 500]) {
      const expected = { ...timeline.locate(min * MIN), gone: true };
      expect(findPlace(at('old', 5, min), HOURS)).toEqual(expected);
      expect(findPlace({ bookPositionMs: min * MIN }, HOURS)).toEqual(expected);
    }
    expect(findPlace(at('old', 5, 10), [])).toEqual({ partIndex: 0, offsetMs: 0, gone: true });
  });
  test('a book that was only marked is at its start', () => {
    expect(findPlace(at('', 0, 0), HOURS)).toEqual({ partIndex: 0, offsetMs: 0, gone: false });
  });
  test('a file that is there twice: the one nearest to the time in the book', () => {
    const twice = files(['f1', 60], ['f2', 60], ['f1', 60]);
    expect(findPlace(at('f1', 10, 10), twice).partIndex).toBe(0);
    expect(findPlace(at('f1', 10, 130), twice).partIndex).toBe(2);
  });
});

describe('the time in the book', () => {
  test('is worked out from the file, on the lengths here', () => {
    expect(bookMsOf(at('f2', 10, 130), HOURS)).toBe(70 * MIN);
    expect(bookMsOf(at('f2', 10, 130), undefined)).toBe(130 * MIN);
    expect(bookMsOf(at('f2', 10, 130), [])).toBe(130 * MIN);
    expect(bookMsOf(at('old', 10, 130), HOURS)).toBe(130 * MIN);
  });
  test('stays inside the file when its length is too short; the last one may be at its end', () => {
    expect(bookMsAt(0, 75 * MIN, HOURS)).toBe(60 * MIN - 1);
    expect(bookMsAt(2, 75 * MIN, HOURS)).toBe(180 * MIN);
  });
});

describe('samePlace', () => {
  test('one file: 30 s or less apart, whatever the times in the book say', () => {
    expect(samePlace(at('f2', 10, 70), at('f2', 10.5, 130))).toBe(true);
    expect(samePlace(at('f2', 10, 70), at('f2', 10.51, 70))).toBe(false);
    expect(samePlace(at('gone', 10), at('gone', 10.5), read())).toBe(true);
  });
  test('two files: only at their border, and only with lengths that were read', () => {
    const [end, start] = [at('f1', 59.8), at('f2', 0.2)];
    expect(samePlace(end, start, read())).toBe(true);
    expect(samePlace(start, end, read())).toBe(true);
    expect(samePlace(at('f1', 59), start, read())).toBe(false);
    expect(samePlace(end, start, guessed())).toBe(false);
    expect(samePlace(end, start)).toBe(false);
    expect(samePlace(end, at('gone', 0.2), read())).toBe(false);
  });
  test('two files at one time in the book are two places', () => {
    expect(samePlace(at('f2', 10, 130), at('f3', 10, 130), read())).toBe(false);
  });
  test('an offset well past its file means that length is wrong', () => {
    expect(samePlace(at('f1', 60.4), at('f2', 0.2), read())).toBe(true);
    expect(samePlace(at('f1', 75), at('f2', 15), read())).toBe(false);
  });
  test('the start of a book that was only marked is the start of its first file', () => {
    expect(samePlace(at('', 0), at('f1', 0.5), read())).toBe(true);
    expect(samePlace(at('', 0), at('f2', 0.5), read())).toBe(false);
    expect(samePlace(at('', 0), at('', 0))).toBe(true);
    expect(samePlace(at('', 0), at('f1', 0))).toBe(false); // first file not known
  });
  test('without a file nobody can tell', () => {
    expect(samePlace({ bookPositionMs: 5 }, at('f1', 0), read())).toBe(false);
  });
});

test('equalPlace: the very same file and time; the time in the book only without a file', () => {
  expect(equalPlace(at('f1', 5, 5), at('f1', 5, 65))).toBe(true);
  expect(equalPlace(at('f1', 5, 65), at('f2', 5, 65))).toBe(false);
  expect(equalPlace({ bookPositionMs: 5 * MIN }, at('f1', 5, 5))).toBe(true);
});

test('partsOfEntry: any guess makes the lengths unreliable', () => {
  expect(partsOfEntry({ parts: HOURS }).read).toBe(true);
  expect(partsOfEntry({ parts: HOURS, unread: true }).read).toBe(false);
  expect(partsOfEntry({ parts: HOURS, durationEstimated: true }).read).toBe(false);
});

describe('review of task 1', () => {
  const H = 3_600_000;
  const book = (...ids: string[]) => ({ parts: ids.map((fileId) => ({ fileId, durationMs: H })), read: true });
  const place = (partFileId: string, partOffsetMs: number, bookPositionMs: number) => ({ partFileId, partOffsetMs, bookPositionMs });

  it('time past the end of a file is not time in the next one', () => {
    expect(placeDistance(place('f1', H + 30_000, H + 30_000), place('f2', 60_000, H + 60_000), book('f1', 'f2'))).toBe(60_000);
  });

  it('a file that is in the book twice makes two places', () => {
    const [first, second] = [place('f1', 600_000, 600_000), place('f1', 600_000, 2 * H + 600_000)];
    expect(samePlace(first, second, book('f1', 'f2', 'f1'))).toBe(false);
    expect(samePlace(second, { ...second }, book('f1', 'f2', 'f1'))).toBe(true);
  });

  it('an incomplete record is never the same place', () => {
    expect(samePlace(place('', 0, 600_000), place('', 0, 6_000_000), book('f1'))).toBe(false);
    const { partOffsetMs: _, ...bare } = place('f1', 0, 600_000);
    expect(samePlace(bare, { ...bare, bookPositionMs: 1_200_000 }, book('f1'))).toBe(false);
  });

  it('a book only marked finished stands where its first file starts', () => {
    expect(equalPlace(place('', 0, 0), place('f1', 0, 0))).toBe(true);
    expect(equalPlace(place('', 0, 0), place('f1', 5, 5))).toBe(false);
  });
});

describe('an uneven MP3 that was measured since', () => {
  // The player took it for 200 min; it is 100 min long, and half of that is over after a tenth of its bytes.
  const since = '2026-12-30T12:00:00.000Z';
  const parts = [{ fileId: 'f1', durationMs: 100 * MIN, uneven: { durationMs: 100 * MIN, guessMs: 200 * MIN, at: [0.1] }, since }];
  const [before, after] = ['2026-12-30T11:00:00.000Z', '2026-12-30T13:00:00.000Z'];
  const offsetOf = (p: Place): number => findPlace(p, parts).offsetMs / MIN;

  test('a place from before leads where it always led', () => {
    expect(offsetOf({ ...at('f1', 20), listenedAt: before } as Place)).toBe(50);
    expect(offsetOf({ ...at('f1', 110), updatedAt: before } as Place)).toBe(75);
    expect(offsetOf({ ...at('f1', 20), createdAt: before } as Place)).toBe(50);
  });
  test('one from after is a time of the sound, as is one of no date', () => {
    expect(offsetOf({ ...at('f1', 20), listenedAt: after, updatedAt: before } as Place)).toBe(20);
    expect(offsetOf(at('f1', 20))).toBe(20);
    expect(offsetOf({ ...at('f1', 101), listenedAt: after } as Place)).toBe(101);
  });
  test('one far past its end can only be a guess', () => {
    expect(offsetOf({ ...at('f1', 190), listenedAt: after } as Place)).toBeCloseTo(97.2, 1);
  });
  test('the two are compared by the sound', () => {
    expect(samePlace({ ...at('f1', 20), listenedAt: before } as Place, { ...at('f1', 50), listenedAt: after } as Place, { parts, read: true })).toBe(true);
  });
});
