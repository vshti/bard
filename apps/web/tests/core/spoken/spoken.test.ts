// @vitest-environment jsdom
/** The text of an audiobook: sentences of the words that were heard, what is said when, and where something is said. */
import { expect, it } from 'vitest';
import { LineMaker, type Word } from '../../../src/core/spoken/lines';
import { fitted, further, isWhole, parseTranscript, type Transcript } from '../../../src/core/spoken/record';
import { SpokenText } from '../../../src/core/spoken/text';
import { bodyOf, plainText } from '../../../src/core/reading/bookText';

/** One word every 300 ms, from this moment on. */
const words = (from: number, text: string): Word[] => text.split(' ').map((w, i) => [from + i * 300, w, 90]);

it('makes sentences, also across two pieces', () => {
  const maker = new LineMaker();
  const first = maker.hear(words(1000, 'It was late. Mr. Pell said, “Wait here.” He went'), 4000);
  expect(first.lines.map((l) => l[2])).toEqual(['It was late.', 'Mr. Pell said, “Wait here.”']);
  expect(first.lines[0]!.slice(0, 2)).toEqual([1000, 1900]);
  // What isn't over yet would be heard once more after a stop.
  expect(first.toMs).toBe(1000 + 8 * 300);
  const second = maker.hear(words(4000, 'away. Nobody saw'), 5000);
  expect(second.lines.map((l) => l[2])).toEqual(['He went away.']);
  expect(maker.end(5000).map((l) => l[2])).toEqual(['Nobody saw']);
  expect(maker.end(5000)).toEqual([]);
});

it('ends a sentence at a long silence and when it never ends', () => {
  const maker = new LineMaker();
  expect(maker.hear([...words(0, 'chapter one'), ...words(8000, 'the sea')], 8600).lines.map((l) => l[2])).toEqual(['chapter one']);
  expect(maker.hear([], 20_000)).toEqual({ lines: [[8000, 9000, 'the sea']], toMs: 20_000 });
  const endless = new LineMaker().hear(words(0, Array(200).fill('and').join(' ')), 60_000);
  expect(Math.max(...endless.lines.map((l) => l[2].split(' ').length))).toBeLessThan(70);
});

const transcript: Transcript = {
  schemaVersion: 1,
  bookId: 'b',
  updatedAt: '',
  parts: [
    { fileId: 'one', size: 1, toMs: 10_000, whole: true, lines: [[0, 900, 'Part one.'], [1000, 3000, 'The sea was calm, & Marit’s café shut.'], [6000, 8000, 'She said: “It’s']] },
    { fileId: 'two', size: 2, toMs: 5000, whole: false, lines: [[100, 900, 'late.”'], [2000, 4000, 'The seal swam off.']] },
  ],
};
const parts = [{ fileId: 'one', durationMs: 10_000 }, { fileId: 'two', durationMs: 20_000 }, { fileId: 'three', durationMs: 5000 }];
const text = new SpokenText(transcript, parts, [{ title: 'One', startMs: 0 }, { title: 'Two', startMs: 5500 }, { title: 'Three', startMs: 25_000 }]);

it('tells what is said then, and nothing where nobody has listened', () => {
  expect(text.at(0, 3500)?.index).toBe(1);
  expect(text.at(0, 0)?.index).toBe(0);
  expect(text.at(1, 50)?.index).toBe(3);
  expect(text.at(1, 4500)?.index).toBe(4);
  expect(text.at(1, 5001)).toBeNull();
  expect(text.at(2, 0)).toBeNull();
  expect(text.bookMsOf(text.sentence(4)!)).toBe(12_000);
  expect(text.sentence(5)).toBeNull();
});

it('puts the sentences into the chapters, and a character of the page is one of the text', () => {
  expect(text.chapters.map((c) => [c.from, c.to])).toEqual([[0, 2], [2, 5], [5, 5]]);
  for (const chapter of [0, 1, 2]) {
    const { text: read, units } = plainText(bodyOf(text.html(chapter), 'x'));
    expect(text.chapters[chapter]!.units).toBe(units.length ? read.replaceAll('\n', '').length : 0);
  }
  const { text: page, units } = plainText(bodyOf(text.html(1), 'x'));
  const last = text.sentence(4)!;
  const start = units.lastIndexOf(last.place.unit); // the border before it has the same number
  expect(page.slice(start, start + last.units)).toBe('The seal swam off.');
  expect(text.placeAt(5000)).toEqual({ chapter: 0, unit: text.chapters[0]!.units });
  expect(text.unitsBefore(text.placeAt(99_000))).toBe(text.chapters[0]!.units + text.chapters[1]!.units);
});

it('finds a line without its commas, case and accents, and across sentences', () => {
  expect(text.search('calm marits CAFE').map((h) => [h.sentence.index, h.before, h.match, h.after])).toEqual([[1, 'The sea was ', 'calm, & Marit’s café', ' shut.']]);
  expect(text.search('it’s late')[0]).toMatchObject({ bookMs: 6000, match: 'It’s' });
  expect(text.search('sea').map((h) => h.sentence.index)).toEqual([1, 4]); // the beginning of a word is enough
  expect(text.search('eal')).toEqual([]);
  expect(text.search('?!')).toEqual([]);
});

it('takes only what is this book’s, and the one that has more', () => {
  expect(parseTranscript(JSON.parse(JSON.stringify(transcript)), 'b')).toEqual(transcript);
  expect(parseTranscript(transcript, 'c')).toBeNull();
  expect(parseTranscript({ ...transcript, schemaVersion: 2 }, 'b')).toBeNull();
  expect(parseTranscript({ ...transcript, parts: [{ fileId: 'x' }] }, 'b')).toBeNull();
  const files = [{ fileId: 'two', size: 2 }, { fileId: 'one', size: 9 }];
  expect(fitted(transcript, files).parts.map((p) => p.fileId)).toEqual(['two']);
  expect(isWhole(transcript, [{ fileId: 'one', size: 1 }])).toBe(true);
  expect(isWhole(transcript, files)).toBe(false);
  expect(isWhole(null, [])).toBe(false);
  expect(further(fitted(transcript, files), transcript)).toBe(transcript);
});
