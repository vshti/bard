/**
 * Book timeline (plan Task 7 + Addendum A6).
 *
 * A multi-part book is played as one continuous "book time"; the timeline
 * maps that onto (part, offset) pairs and answers "which chapter am I in".
 */
import { expect, test } from 'vitest';
import { bookMsAt } from '../../src/core/sync/place';
import { buildChapters, Timeline } from '../../src/core/timeline';

test('buildChapters: a single part keeps its three embedded chapters unchanged', () => {
  const chapters = buildChapters(
    [
      {
        durationMs: 180000,
        chapters: [
          { title: 'One', startMs: 0 },
          { title: 'Two', startMs: 60000 },
          { title: 'Three', startMs: 120000 },
        ],
      },
    ],
    'The Way of Kings',
  );
  expect(chapters).toEqual([
    { title: 'One', startMs: 0 },
    { title: 'Two', startMs: 60000 },
    { title: 'Three', startMs: 120000 },
  ]);
});

test('buildChapters: two parts without embedded chapters become Part 1 / Part 2', () => {
  const chapters = buildChapters(
    [
      { durationMs: 1000, chapters: [] },
      { durationMs: 2000, chapters: [] },
    ],
    'Some Book',
  );
  expect(chapters).toEqual([
    { title: 'Part 1', startMs: 0 },
    { title: 'Part 2', startMs: 1000 },
  ]);
});

test('buildChapters: a single part without chapters falls back to the book title', () => {
  const chapters = buildChapters([{ durationMs: 5000, chapters: [] }], 'Some Book');
  expect(chapters).toEqual([{ title: 'Some Book', startMs: 0 }]);
});

test('buildChapters: embedded chapters get each part offset added', () => {
  const chapters = buildChapters(
    [
      { durationMs: 1000, chapters: [{ title: 'A', startMs: 0 }, { title: 'B', startMs: 400 }] },
      { durationMs: 2000, chapters: [{ title: 'C', startMs: 0 }, { title: 'D', startMs: 700 }] },
    ],
    'Two Parter',
  );
  expect(chapters).toEqual([
    { title: 'A', startMs: 0 },
    { title: 'B', startMs: 400 },
    { title: 'C', startMs: 1000 },
    { title: 'D', startMs: 1700 },
  ]);
});

test('buildChapters: a part without embedded chapters contributes a Part N chapter (A6)', () => {
  const chapters = buildChapters(
    [
      { durationMs: 1000, chapters: [{ title: 'A', startMs: 0 }] },
      { durationMs: 2000, chapters: [] },
      { durationMs: 500, chapters: [{ title: 'C', startMs: 0 }] },
    ],
    'Mixed Book',
  );
  expect(chapters).toEqual([
    { title: 'A', startMs: 0 },
    { title: 'Part 2', startMs: 1000 },
    { title: 'C', startMs: 3000 },
  ]);
});

const parts = [
  { fileId: 'p0', durationMs: 1000 },
  { fileId: 'p1', durationMs: 2000 },
];

test('locate and bookMsAt round-trip across parts', () => {
  const timeline = new Timeline(parts, []);
  const samples: Array<[number, number]> = [
    [0, 0],
    [0, 999],
    [1, 0],
    [1, 1500],
    [1, 2000],
  ];
  for (const [partIndex, offsetMs] of samples) {
    const bookMs = bookMsAt(partIndex, offsetMs, parts);
    expect(timeline.locate(bookMs)).toEqual({ partIndex, offsetMs });
  }
});

test('locate: boundaries go to the next part and clamp at both ends (Review Focus 3)', () => {
  const timeline = new Timeline(parts, []);
  expect(timeline.totalMs).toBe(3000);
  // The exact end of part 0 is the start of part 1.
  expect(timeline.locate(1000)).toEqual({ partIndex: 1, offsetMs: 0 });
  // Past the end: the last part, at its duration.
  expect(timeline.locate(3000 + 5000)).toEqual({ partIndex: 1, offsetMs: 2000 });
  // Before the start: the very beginning.
  expect(timeline.locate(-1)).toEqual({ partIndex: 0, offsetMs: 0 });
});

test('chapterAt: an exact start returns that chapter; endMs is the next start or totalMs', () => {
  const chapters = [
    { title: 'One', startMs: 0 },
    { title: 'Two', startMs: 1500 },
    { title: 'Three', startMs: 2500 },
  ];
  const timeline = new Timeline(parts, chapters);
  expect(timeline.chapterAt(1500)).toEqual({
    index: 1,
    chapter: { title: 'Two', startMs: 1500 },
    startMs: 1500,
    endMs: 2500,
  });
  expect(timeline.chapterAt(0)).toEqual({
    index: 0,
    chapter: { title: 'One', startMs: 0 },
    startMs: 0,
    endMs: 1500,
  });
  expect(timeline.chapterAt(2999)).toEqual({
    index: 2,
    chapter: { title: 'Three', startMs: 2500 },
    startMs: 2500,
    endMs: 3000,
  });
});