// @vitest-environment jsdom
/** The emulator check `ebook-paired` rests on this: the demo's ebook is found in what the fake Drive says was heard. */
import { expect, test } from 'vitest';
import { pairedTable } from '../../src/core/pairing/table';
import { plainText } from '../../src/core/reading/bookText';
import { compassAloud, PAPER_COMPASS } from '../../src/dev/demoBooks';

test('the Paper Compass is found in the two files of Far Harbour', () => {
  const texts = PAPER_COMPASS.chapters!.map(({ body }) => plainText(new DOMParser().parseFromString(`<body>${body}</body>`, 'text/html').body));
  const [a, b] = compassAloud([60, 180]);
  const sound = (fileId: string, durationMs: number, lines: typeof a) => ({ fileId, size: 1, ext: 'mp3', durationMs, lines: lines! });
  const table = pairedTable({ chapters: texts.map((t, i) => ({ path: `${i}.xhtml`, units: t.text.length })), texts, sounds: [sound('a', 60_000, a), sound('b', 180_000, b)], toc: [], of: 'k' })!;
  expect(table.begin.length).toBeGreaterThan(110);
  expect(table.file.filter((f) => f === 0).length).toBeGreaterThan(27);
  expect([...table.chapter].every((c, i) => !i || c >= table.chapter[i - 1]!)).toBe(true);
});
