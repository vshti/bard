// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { samePlace } from '../../../src/core/sync/place';
import {
  chapterFileId, countUnits, pageOf, partsOf, rangeAt, textIn, textsIn, toFilePlace, toTextPlace, unitsBefore, visibleAt, type Chapter,
} from '../../../src/core/reading/units';

const body = (html: string): HTMLElement =>
  new DOMParser().parseFromString(`<html xmlns="http://www.w3.org/1999/xhtml"><body>${html}</body></html>`, 'application/xhtml+xml').body;

const SAMPLE = `<h1>One</h1>
<p>ab<b>cd</b> e<i><u>f</u></i></p><style>p{}</style><div><img alt="x"/><p/><svg xmlns="http://www.w3.org/2000/svg"><text>in</text></svg></div>
<p>a \u{1f984} b</p>`;

describe('units', () => {
  it('counts a character as one and a picture as a thousand', () => {
    expect(countUnits(body('<p>ab<b>cd</b></p><img/><p>e</p>'))).toBe(1005);
    expect(countUnits(body('<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>'))).toBe(1);
    expect(countUnits(body('<svg xmlns="http://www.w3.org/2000/svg"><image/><text>a</text></svg>'))).toBe(1000);
    expect(countUnits(body(''))).toBe(1);
  });

  it('gives the words between two units as one line', () => {
    const root = body('<p>One <b>two</b>\n  three. Fo\u00adur.</p><p>Five.</p>');
    const at = (words: string): number => root.textContent!.indexOf(words);
    expect(textIn(root, 0, at(' Fo'))).toBe('One two three.');
    expect(textIn(root, at('Fo'), at('Five'))).toBe('Four.');
    expect(textIn(root, at('Five'), 9999)).toBe('Five.');
  });

  it('gives the words of many at once as it does one by one', () => {
    const root = body('<p>One <b>two</b>\n  three. Fo\u00adur.</p><img/><p>Five <i>six</i>.</p>');
    const units = countUnits(root);
    const spans = [0, 5, 14, 24, 500, units - 10].flatMap((from) => [3, 12, 1100].map((n) => ({ from, to: Math.min(units, from + n) })));
    expect(textsIn(root, spans)).toEqual(spans.map(({ from, to }) => textIn(root, from, to)));
  });

  it('comes back to every point of the text', () => {
    const root = body(SAMPLE);
    const walker = document.createTreeWalker(root, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement!.closest('style, svg')) continue;
      for (let offset = 0; offset < node.nodeValue!.length; offset++) {
        const unit = unitsBefore(root, node, offset);
        const range = rangeAt(root, unit);
        const half = /[\udc00-\udfff]/.test(node.nodeValue![offset]!);
        expect([range.startContainer, range.startOffset]).toEqual([node, half ? offset - 1 : offset]);
        expect(range.collapsed).toBe(true);
      }
    }
  });

  it('knows how much is before an element, a picture, and the end', () => {
    const root = body('<p>abc</p><p>de<img/>f</p><p>gh</p>');
    const [first, second, third] = root.children as unknown as HTMLElement[];
    expect(unitsBefore(root, root, 0)).toBe(0);
    expect(unitsBefore(root, first!, 1)).toBe(3);
    expect(unitsBefore(root, second!, 0)).toBe(3);
    expect(unitsBefore(root, second!, 1)).toBe(5);
    expect(unitsBefore(root, second!, 2)).toBe(1005);
    expect(unitsBefore(root, second!, 3)).toBe(1006);
    expect(unitsBefore(root, third!, 0)).toBe(1006);
    expect(unitsBefore(root, root, 3)).toBe(1008);
    expect(unitsBefore(root, second!.querySelector('img')!, 0)).toBe(1005);
  });

  it('counts a point inside a drawing as before it', () => {
    const root = body('<p>a</p><svg xmlns="http://www.w3.org/2000/svg"><text>in</text></svg>');
    expect(unitsBefore(root, root.querySelector('text')!.firstChild!, 1)).toBe(1);
  });

  it('ends at the end', () => {
    const root = body('<p>abc</p>');
    const range = rangeAt(root, 99);
    expect(range.startContainer.nodeValue).toBe('abc');
    expect(range.startOffset).toBe(3);
    expect(rangeAt(body(''), 5).startContainer.nodeName).toBe('body');
  });

  it('shows the next thing that can be seen', () => {
    const root = body('<p>ab</p>\n   \n<p> cd</p>\n<img alt="m"/>\n');
    const at = (unit: number): string => {
      const v = visibleAt(root, unit);
      return 'startContainer' in v ? v.toString() : v.localName;
    };
    expect(at(0)).toBe('a');
    expect(at(2)).toBe('c'); // the white space between the paragraphs
    expect(at(8)).toBe('c');
    expect(at(11)).toBe('img');
    expect(visibleAt(body(''), 3)).toBeDefined();
  });
});

describe('places', () => {
  const chapters: Chapter[] = [
    { path: 'a.xhtml', units: 3000 }, { path: 'notes.xhtml', units: 0 }, { path: 'map.xhtml', units: 1000 },
    { path: 'map2.xhtml', units: 1000 }, { path: 'b.xhtml', units: 500 },
  ];

  it('is a file in the book and a time in it', () => {
    expect(toFilePlace({ chapter: 4, unit: 100 }, 'E', chapters)).toEqual({ partFileId: 'E!b.xhtml', partOffsetMs: 6000, bookPositionMs: 306_000 });
    for (const place of [{ chapter: 0, unit: 0 }, { chapter: 0, unit: 2999 }, { chapter: 1, unit: 700 }, { chapter: 4, unit: 499 }]) {
      expect(toTextPlace(toFilePlace(place, 'E', chapters), 'E', chapters)).toEqual(place);
    }
  });

  it('is found by its time once its file is gone, and the start is the start', () => {
    expect(toTextPlace({ partFileId: 'E!gone.xhtml', partOffsetMs: 5, bookPositionMs: 186_000 }, 'E', chapters)).toEqual({ chapter: 2, unit: 100 });
    expect(toTextPlace({ partFileId: '', partOffsetMs: 0, bookPositionMs: 0 }, 'E', chapters)).toEqual({ chapter: 0, unit: 0 });
  });

  it('keeps two chapters of one picture apart', () => {
    const book = partsOf('E', chapters, true);
    expect(samePlace(toFilePlace({ chapter: 2, unit: 0 }, 'E', chapters), toFilePlace({ chapter: 3, unit: 0 }, 'E', chapters), book)).toBe(false);
  });

  it('numbers pages alike everywhere', () => {
    expect([pageOf(0), pageOf(89_999), pageOf(90_000), pageOf(-5)]).toEqual([1, 1, 2, 1]);
    expect(chapterFileId('E', 'x/ä.xhtml')).toBe('E!x/ä.xhtml');
  });
});
