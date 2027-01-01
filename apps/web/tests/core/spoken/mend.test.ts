// @vitest-environment jsdom
/** An ebook that helps: its names, its words where the audiobook says the same, and what stays as it was heard. */
import { expect, it } from 'vitest';
import { EbookError, isSameTitle, namesIn, readEbook } from '../../../src/core/spoken/ebook';
import { alike, bookWords, mend, Mender } from '../../../src/core/spoken/mend';
import type { Line } from '../../../src/core/spoken/record';
import { makeEpub } from '../../../src/dev/makeEpub';

const BOOK = [
  'Maravel Oshun had counted the boats twice before the bell rang. “There are nine,” she said, “and there ought to be ten.”',
  'Old Teskarin laughed at that—he always did—and went on mending his net under the yellow lamp beside the harbour wall.',
  'Nobody in Quellenmoor had seen the tenth boat leave, although the tide had been high and the moon had been full.',
  'Somebody sighed, and somebody else closed a window.',
  'So Maravel took the lantern, and her brother’s coat, and walked down to the water to ask the Ferrywight about it.',
];
const book = bookWords(BOOK.join('\n'));
const heard = (lines: string[]): string[] => mend(lines, book).lines;

it('writes the names and the marks as the book has them', () => {
  expect(
    heard([
      'Marvel Ocean had counted the boats twice before the bell rang.',
      'There are nine, she said, and there ought to be 10.',
      'Old Tess Karen laughed at that. He always did and went on mending his net under the yellow lamp beside the harbor wall.',
      'Nobody in Quellen Moore had seen the tenth boat leave, although the tide had been high and the moon had been full.',
    ]),
  ).toEqual([
    'Marvel Ocean had counted the boats twice before the bell rang.', // what comes before the first sure place can't be told
    '“There are nine,” she said, “and there ought to be 10.',
    'Old Teskarin laughed at that— he always did— and went on mending his net under the yellow lamp beside the harbour wall.',
    'Nobody in Quellenmoor had seen the tenth boat leave, although the tide had been high and the moon had been full.',
  ]);
});

it('leaves what is said in another way, or only there', () => {
  const lines = [
    'had counted the boats twice before the bell rang.',
    'Careful, the steps are wet! Somebody shouted from above.',
    'Old Teskarin sighed at that, and went on mending his net under the yellow lamp beside the harbour wall.',
  ];
  const mended = heard(lines);
  expect(mended[1]).toBe(lines[1]);
  expect(mended[2]).toContain('Teskarin sighed at that');
  // A thought that is said aloud.
  const thought = bookWords('The bell rang again at noon. She wanted to know where the boat had gone, and who had taken it. I want nothing else, she thought, and the words were hers.');
  expect(mend(['The bell rang again at noon. I want to know where the boat had gone, and who has taken it.'], thought).lines).toEqual(['The bell rang again at noon. I want to know where the boat had gone, and who has taken it.']);
});

it('hears names whose sounds went to the word beside it, and leaves another form of a word', () => {
  const its = bookWords('They stood for a while near Oskar Renn beside the old road. The captain was shielding the lamp with one hand.');
  const heard = 'They stood for a while near ask cerenn beside the old road. The captain was shielded the lamp with one hand.';
  expect(mend([heard], its).lines).toEqual([heard.replace('ask cerenn', 'Oskar Renn')]);
});

it('finds another book out', () => {
  const other = Array.from({ length: 60 }, (_, i): Line => [i, i + 1, `On day ${i} the train to the north was late again, and we waited`]);
  const mender = new Mender(book);
  expect(mender.fits).toBeNull();
  mender.mend(other);
  expect(mender.fits).toBe(false);
  const own = new Mender(book);
  let lines: Line[] = [];
  for (let n = 0; n < 8; n++) for (const text of BOOK) lines = own.mend([...lines, [lines.length, lines.length + 1, text.toLowerCase()]]);
  expect(own.fits).toBe(true);
  expect(lines.at(-1)).toEqual([39, 40, BOOK[4]]);
});

it('hears when two words sound alike', () => {
  for (const [a, b] of [['yasna', 'jasnah'], ['caledon', 'kaladin'], ['atm', 'atium'], ['zaydan', 'xaden']] as const) expect(alike(a, b), a).toBeGreaterThan(0.6);
  for (const [a, b] of [['said', 'asked'], ['he', 'she'], ['walked', 'ran']] as const) expect(alike(a, b), a).toBeLessThan(0.6);
});

it('reads the text of an EPUB, and its names', async () => {
  const body = BOOK.map((p) => `<p>${p.replace('Maravel', '<i>M</i>aravel')}</p>`).join('').repeat(5);
  const file = async (o: object = {}): Promise<Blob> => new Blob([(await makeEpub({ title: 'The Tenth Boat', author: 'A', chapters: [{ path: 'one.xhtml', title: 'One', body }], ...o } as never)) as Uint8Array<ArrayBuffer>]);
  const { text } = await readEbook(await file());
  expect(text).toContain('So Maravel took the lantern');
  expect(namesIn(text)).toEqual(['Oshun', 'Teskarin', 'Quellenmoor', 'Maravel', 'Ferrywight']);
  await expect(readEbook(await file({ drm: true }))).rejects.toEqual(new EbookError('protected'));
  await expect(readEbook(new Blob(['no book']))).rejects.toMatchObject({ why: 'damaged' });
});

it('knows where its contents lead to, by chapter and within one', async () => {
  const chapters = [
    { path: 'one.xhtml', title: 'The Boat', body: `<h1>1</h1>${BOOK.map((p) => `<p>${p}</p>`).join('').repeat(4)}` },
    { path: 'two.xhtml', title: 'The Lamp', body: `<p>A lamp was lit.</p><h2 id="later">Later</h2><p>It went out.</p>` },
  ];
  const nav = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="one.xhtml">The <b>Boat</b></a></li><li><a href="two.xhtml#later">Later</a></li><li><a href="none.xhtml">Nowhere</a></li></ol></nav></body></html>';
  const bytes = (await makeEpub({ title: 'T', chapters, files: { 'nav.xhtml': nav } } as never)) as Uint8Array<ArrayBuffer>;
  const { text, chapters: found } = await readEbook(new Blob([bytes]));
  expect(found.map((c) => c.title)).toEqual(['The Boat', 'Later']);
  expect(found[0]!.at).toBe(0);
  expect(text.slice(found[1]!.at)).toMatch(/^\s*Later\s+It went out/);
});

it('knows the same title', () => {
  expect(isSameTitle('The Tenth Boat (1 of 2) [Dramatized]', 'Tenth Boat')).toBe(true);
  expect(isSameTitle('The Tenth Boat', 'The Ninth Boat')).toBe(false);
  expect(isSameTitle('(1)', '(2)')).toBe(false);
});
