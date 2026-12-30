// @vitest-environment jsdom
/** Plan 6.3: what is a name, and where it came up before. */
import { describe, expect, it } from 'vitest';
import { cleanChapter } from '../../../src/core/reading/clean';
import { NotOnDeviceError, type EbookFiles } from '../../../src/core/reading/ebookFiles';
import { lookBack, type Mention } from '../../../src/core/reading/lookBack';
import { rangeAt } from '../../../src/core/reading/units';

const page = (body: string): string => `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`;
const bodyOf = (text: string): HTMLElement => new DOMParser().parseFromString(cleanChapter(text, 'application/xhtml+xml'), 'application/xhtml+xml').body as HTMLElement;

/** Held is the last time that the word is in this chapter, or the `nth`. */
async function ask(bodies: Array<string | Error>, word: string, { chapter = bodies.length - 1, nth = -1, until = undefined as { chapter: number; unit: number } | undefined, end = undefined as typeof until, units = 100 } = {}) {
  const texts = bodies.map((b) => (typeof b === 'string' ? page(b) : b));
  const files = { text: async (p: string) => { const t = texts[+p]!; if (typeof t !== 'string') throw t; return t; } } as unknown as EbookFiles;
  const all = bodyOf(texts[chapter] as string).textContent!;
  const at = [...all.matchAll(new RegExp(word, 'g'))].at(nth)!.index;
  const held = { chapter, unit: at };
  const out = { isName: null as boolean | null, found: [] as Mention[], notHere: 0 };
  for await (const step of lookBack(files, texts.map((_, i) => ({ path: String(i), units })), { word, held, until: until ?? held, end: end ?? { chapter: 99, unit: 0 } }, new AbortController().signal)) {
    if ('isName' in step) out.isName = step.isName;
    else if ('notHere' in step) out.notHere++;
    else out.found.push(...step.mentions);
  }
  return out;
}
const said = (found: Mention[]): string[] => found.map((m) => `${m.before}[${m.name}]${m.after}`);

describe('what is a name', () => {
  it.each<[string, string, string, boolean]>([
    ['in the middle of a sentence', '<p>Then came Anna home.</p>', 'Anna', true],
    ['first in its sentence, and in the middle of others', '<p>He saw Anna. It rained. Anna left.</p>', 'Anna', true],
    ['after Mr.', '<p>It was Mr. Hale again. Hale sat.</p>', 'Hale', true],
    ['only first in its sentence, also small elsewhere', '<p>He was never late. Never.</p>', 'Never', false],
    ['only first in its sentence, and once', '<p>It rained. Perhaps he slept.</p>', 'Perhaps', false],
    ['first in what somebody says', '<p>He said, “Nobody knows. Nobody.”</p>', 'Nobody', false],
    ['often first and never small', '<p>Wren ran. Wren fell. Wren wept.</p>', 'Wren', true],
    ['first in a chapter', '<h1>One</h1><p>Perhaps he slept.</p>', 'Perhaps', false],
    ['first in a line of verse', '<p>and so he slept<br/>Perhaps he dreamt</p>', 'Perhaps', false],
    ['after a short answer', '<p>“Is he? No. Perhaps he slept.”</p>', 'Perhaps', false],
    ['after I', '<p>So did I. Perhaps he slept.</p>', 'Perhaps', false],
    ['after a plain quote', "<p>He said, 'Perhaps he slept.'</p>", 'Perhaps', false],
    ['I’m', '<p>Then he said I’m late.</p>', 'I’m', false],
    ['O’Brien', '<p>Then came O’Brien.</p>', 'O’Brien', true],
    ['small', '<p>The ferry left.</p>', 'ferry', false],
    ['I', '<p>Then so did I.</p>', 'I', false],
    ['only in a heading', '<h1>The Long Way Home</h1><p>It rained. Way off.</p>', 'Way', false],
  ])('%s', async (_, text, word, is) => expect((await ask([text], word)).isName).toBe(is));
});

describe('its earlier mentions', () => {
  it('whole sentences in the order of the book, none after the held one, none twice', async () => {
    const { found } = await ask(['<p>It rained. The boy, Tom, saw Anna wave to Anna. He ran.</p>', '<p>“Go!” said Anna. Then Anna slept. And Anna woke.</p>', '<p>Anna dies.</p>'], 'Anna', { chapter: 1, nth: 1 });
    expect(said(found)).toEqual(['The boy, Tom, saw [Anna] wave to Anna. ', '“Go!” said [Anna]. '].map((s) => s.trimEnd()));
  });

  it('only up to where the reader was, when the page is only looked at', async () => {
    const { found, isName } = await ask(['<p>He met Anna.</p>', '<p>He left Anna.</p>', '<p>So Anna died.</p>'], 'Anna', { until: { chapter: 1, unit: 3 } });
    expect(isName).toBe(true);
    expect(said(found)).toEqual(['He met [Anna].']);
  });

  it('no word of a sentence from beyond that', async () => {
    const at = { chapter: 0, unit: 17 };
    const { found } = await ask(['<p>Then Anna told To: he would die. He left Anna.</p>', '<p>So Anna died.</p>'], 'Anna', { until: at, end: at });
    expect(said(found)).toEqual(['Then [Anna] told To…']);
    const list = await ask(['<p>Anna</p><p>Then Bo killed her.</p>', '<p>So Anna died.</p>'], 'Anna', { until: { chapter: 0, unit: 4 }, end: { chapter: 0, unit: 4 } });
    expect(said(list.found)).toEqual(['[Anna]…']);
  });

  it('a capital that is read only later proves nothing', async () => {
    expect((await ask(['<p>It rained. Rose sat.</p>', '<p>He saw Rose.</p>'], 'Rose', { chapter: 0 })).isName).toBe(false);
  });

  it('in a list of people, with what it says of them', async () => {
    const { found } = await ask(['<dl><dt><b>Anna Holt</b></dt><dd>Runs the mill.</dd><dt>Tom</dt><dd>Anna’s son. Runs.</dd></dl>', '<p>There was Anna.</p>'], 'Anna');
    expect(said(found)).toEqual(['[Anna] Holt: Runs the mill.', 'Tom: [Anna]’s son.']);
  });

  it('as somebody’s, with soft hyphens, in parts of another look; not inside of another word', async () => {
    const { found } = await ask(['<p>It was Anna’s hat, by An\u00adna, for <i>An</i>na. No Annabel, no Joanna.</p>', '<p>Now Anna’s gone.</p>'], 'Anna’s');
    expect(said(found)).toEqual(['It was [Anna]’s hat, by Anna, for Anna.']);
  });

  it('O’Brien and Anne-Marie, however they are written; accents too', async () => {
    expect((await ask(["<p>See O'Brien.</p>", '<p>See O’Brien.</p>'], 'O’Brien')).found).toHaveLength(1);
    expect((await ask(['<p>See Anne‑Marie.</p>', '<p>See Anne-Marie.</p>'], 'Anne-Marie')).found).toHaveLength(1);
    expect((await ask([`<p>See ${'Zoé'.normalize('NFD')}.</p>`, '<p>See Zoé.</p>'], 'Zoé')).found).toHaveLength(1);
  });

  it('held in capitals, it is looked for as it is mostly written', async () => {
    expect(said((await ask(['<p>He met Anna twice.</p>', '<p>ANNA WENT OUT.</p>'], 'ANNA')).found)).toEqual(['He met [Anna] twice.']);
  });

  it('its place is that of the word on the page', async () => {
    const text = '<p>One  two <img src="a.png" alt=""/></p><p>See Anna now.</p>';
    const { found } = await ask([text, '<p>See Anna.</p>'], 'Anna');
    const range = rangeAt(bodyOf(page(text)), found[0]!.place.unit);
    expect(range.startContainer.nodeValue!.slice(range.startOffset)).toMatch(/^Anna/);
    expect(found[0]!.units).toBe(4);
  });

  it('long sentences are cut on both sides, between words', async () => {
    const { found } = await ask([`<p>${'long '.repeat(80)}Anna ${'more '.repeat(80)}end.</p>`, '<p>See Anna.</p>'], 'Anna');
    const [one] = said(found);
    expect(one!.length).toBeLessThan(250);
    expect(one).toMatch(/^…long .*\[Anna\] more.*…$/);
  });

  it('says how many chapters it couldn’t look through, and passes damaged ones and notes', async () => {
    const { found, notHere } = await ask([new NotOnDeviceError(), new Error('bad'), '<p>He met Anna.</p>', '<p>See Anna.</p>'], 'Anna');
    expect(notHere).toBe(1);
    expect(found).toHaveLength(1);
    expect((await ask(['<p>He met Anna.</p>', '<p>See Anna.</p>'], 'Anna', { units: 0 })).found).toHaveLength(0);
  });
});
