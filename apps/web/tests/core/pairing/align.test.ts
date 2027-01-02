import { expect, test } from 'vitest';
import { align, sentencesIn, type ChapterText, type Recording } from '../../../src/core/pairing/align';
import type { Line } from '../../../src/core/spoken/record';
import { MS, range, said, sentence } from '../../fixtures/pairBook';

const chapter = (paragraphs: string[]): ChapterText => {
  const text = `\n${paragraphs.join('\n')}\n`;
  return { text, units: Array.from(text, (_, i) => i) };
};
const file = (path: string, lines: Line[]): Recording => ({ path, lines, durationMs: (lines.at(-1)?.[1] ?? 0) + 1000 });
const chaptersOf = (texts: ChapterText[]) => texts.map((t, i) => ({ path: `c${i}.xhtml`, units: t.text.length }));
const run = (texts: ChapterText[], files: Recording[]) => align(chaptersOf(texts), texts, files, texts.map((_, i) => ({ title: `Chapter ${i + 1}`, place: { chapter: i, unit: 0 } })));

test('sentences end at their marks and at paragraphs, not at a title', () => {
  const text = '\nMr. Hale came in. “Is it late?” he asked\nNo\n';
  expect(sentencesIn(text).map(([a, b]) => text.slice(a, b))).toEqual(['Mr. Hale came in.', '“Is it late?”', 'he asked', 'No']);
});

test('every sentence gets its time, over two chapters and two files', () => {
  const texts = [chapter(['A page about rights, which nobody reads aloud.']), chapter([range(0, 10).join(' ')]), chapter([range(10, 20).join(' ')])];
  const got = run(texts, [file('a', said(range(0, 12))), file('b', said(range(12, 20)))])!;
  expect(got.fits).toBe(1);
  expect(got.rows).toHaveLength(20);
  got.rows.forEach((r, i) => {
    expect(r.chapter).toBe(i < 10 ? 1 : 2);
    expect(r.audio).toBe(i < 12 ? 'a' : 'b');
    expect(Math.abs(r.begin - (i < 12 ? i : i - 12) * MS)).toBeLessThan(200);
    expect(texts[r.chapter]!.text.slice(r.from, r.to)).toBe(sentence(i));
  });
  expect(got.contents).toEqual([{ title: 'Chapter 2', sentence: 0 }, { title: 'Chapter 3', sentence: 10 }]);
});

test('what is misheard in the middle still has a time, and what was left out has none', () => {
  const texts = [chapter(range(0, 20))];
  const lines = said(range(0, 20));
  lines[5] = [lines[5]![0], lines[5]![1], 'uh mumble mumble nothing clear in all this'];
  const got = run(texts, [file('a', lines)])!;
  expect(got.rows).toHaveLength(20);
  expect(Math.abs(got.rows[5]!.begin - 5 * MS)).toBeLessThan(900);

  const without = run(texts, [file('a', said([...range(0, 8), ...range(11, 20)]))])!;
  expect(without.rows).toHaveLength(17);
  expect(without.rows[8]!.begin).toBeGreaterThan(8 * MS - 200);
});

test('words that only the audiobook has belong to no sentence', () => {
  const added = Array.from({ length: 6 }, () => 'this is a word from the people who made the recording and it goes on');
  const got = run([chapter(range(0, 20))], [file('a', [...said(added), ...said(range(0, 10), 24_000), ...said(added, 64_000), ...said(range(10, 20), 88_000)])])!;
  expect(got.rows).toHaveLength(20);
  expect(got.rows[0]!.begin).toBeGreaterThan(23_000);
  expect(got.rows[9]!.end).toBeLessThan(66_000);
  expect(got.rows[10]!.begin).toBeGreaterThan(87_000);
});

test('a heading that was not understood is at the start of its file', () => {
  const got = run([chapter(range(0, 10)), chapter(['XIV', ...range(10, 20)])], [file('a', said(range(0, 10))), file('b', said(range(10, 20), 3_000))])!;
  expect(got.rows[10]).toMatchObject({ audio: 'b', chapter: 1, begin: 0 });
  expect(got.contents[1]).toEqual({ title: 'Chapter 2', sentence: 10 });
});

test('times go forward in every file, also with every ninth word misheard', () => {
  const wrong = range(0, 60).map((s, i) => s.split(' ').map((w, k) => ((i * 13 + k * 7) % 9 === 0 ? 'zzz' : w)).join(' '));
  const got = run([chapter(range(0, 60))], [file('a', said(wrong))])!;
  for (let i = 1; i < got.rows.length; i++) {
    expect(got.rows[i]!.begin).toBeGreaterThan(got.rows[i - 1]!.begin);
    expect(got.rows[i - 1]!.end).toBeLessThanOrEqual(got.rows[i]!.begin);
  }
});

test('another book is none', () => {
  expect(run([chapter(range(0, 40))], [file('a', said(Array.from({ length: 40 }, (_, i) => `quite different words number ${i} about ships that sail far away tonight`)))])).toBeNull();
  expect(run([chapter(range(0, 40))], [file('a', [])])).toBeNull();
});
