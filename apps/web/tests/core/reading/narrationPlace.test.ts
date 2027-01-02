/** Plan 4.5: the cases the Kotlin tests run too. */
import { expect, test } from 'vitest';
import file from '../../fixtures/narration-place.json';
import { Narration, type NarrationTable } from '../../../src/core/reading/narration';
import { findIn, samePlace, type FilePlace } from '../../../src/core/sync/place';
import { packNarration } from '../../../src/platform/capacitor/packNarration';

type Rows = Array<[chapter: number, from: number, to: number, file: number, begin: number, end: number]>;
const rows = file.sentences as Rows;
const column = (k: number): Uint32Array => Uint32Array.from(rows, (r) => r[k]!);
const table: NarrationTable = {
  v: 1,
  chapters: file.chapters,
  audio: file.audio.map((a) => ({ ...a, at: 0, size: 1, packed: null })) as unknown as NarrationTable['audio'],
  chapter: column(0), from: column(1), to: column(2), file: column(3), begin: column(4), end: column(5),
  contents: [],
};
const narration = new Narration(file.epubId, table);
const book = narration.parts;

test('the native part gets this of it', () => {
  expect(JSON.parse(packNarration(narration, 'k1'))).toEqual(file.packed);
});

test.each(file.places as Array<{ name: string; place: FilePlace; text: FilePlace; sound: FilePlace; found: unknown; stored: number | null }>)(
  '$name', ({ place, text, sound, found, stored }) => {
    expect(book.finer!.translate!(place)).toEqual(text);
    expect(book.translate!(place)).toEqual(sound);
    expect(findIn(place, book)).toEqual(found);
    if (stored !== null) expect(book.stored!(place).bookPositionMs).toBe(stored);
  });

test.each(file.starts)('the sentence at $offsetMs in $file starts at $startMs', ({ file: name, offsetMs, startMs }) => {
  expect(book.sentenceStart!(name, offsetMs)).toBe(startMs);
});

test.each(file.pairs as Array<{ name: string; a: FilePlace; b: FilePlace; same: boolean }>)('$name', ({ a, b, same }) => {
  expect(samePlace(a, b, book)).toBe(same);
  expect(samePlace(b, a, book)).toBe(same);
});

test.each(file.skips)('skip: $name', ({ file: fileId, to, after, at }) => {
  expect(book.skipTo!(fileId, to, after)).toBe(at);
});

test('a place in a file without a word of the book is at the sentence before it, as in NarrationTest.kt', () => {
  const audio = (path: string): NarrationTable['audio'][number] => ({ path, durationMs: 400_000, at: 0, size: 1, packed: null } as unknown as NarrationTable['audio'][number]);
  const paired = new Narration('E1', { ...table, audio: ['opening.mp3', 'a.mp3', 'between.mp3', 'c.mp3', 'credits.mp3'].map(audio), file: Uint32Array.from(rows, (r) => r[3] * 2 + 1) });
  const text = (name: string) => paired.parts.finer!.translate!({ partFileId: `E1!${name}.mp3`, partOffsetMs: 9000, bookPositionMs: 0 });
  expect(text('opening')).toMatchObject({ partFileId: 'E1!OPS/one.xhtml', partOffsetMs: 20 * 60 });
  expect(text('between')).toMatchObject({ partFileId: 'E1!OPS/two & three.xhtml', partOffsetMs: 900 * 60 });
  expect(text('credits')).toMatchObject({ partFileId: 'E1!OPS/two & three.xhtml', partOffsetMs: 9000 * 60 });
});
