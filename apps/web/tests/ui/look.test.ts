/** Plan 4.2 Task 5: how the page looks: what is kept, and what a chapter gets of it. */
import { describe, expect, it } from 'vitest';
import { chapterStyles, defaultLook, dropOwnLook, loadLook, saveLook, type Look } from '../../src/ui/reader/look';
import { rewriteCss } from '../../src/core/reading/css';
import { Kv } from '../fakes/kv';

const look = (change: Partial<Look> = {}): Look => ({ ...defaultLook(), ...change });

describe('what is kept', () => {
  it('one look for all books, and one of its own for a book that has it', async () => {
    const local = new Kv();
    expect(await loadLook(local, 'a')).toEqual({ look: defaultLook(), own: false });
    await saveLook(local, 'a', look({ size: 22 }), false);
    await saveLook(local, 'b', look({ colour: 'sepia' }), true);
    expect(await loadLook(local, 'c')).toEqual({ look: look({ size: 22 }), own: false });
    expect(await loadLook(local, 'b')).toEqual({ look: look({ colour: 'sepia' }), own: true });
    expect(await dropOwnLook(local, 'b')).toEqual(look({ size: 22 }));
    expect(await loadLook(local, 'b')).toEqual({ look: look({ size: 22 }), own: false });
  });

  it('a damaged value falls back alone', async () => {
    const local = new Kv();
    await local.set('reading-look', { ...look({ lines: 'airy' }), size: 400, colour: 'pink', font: 7, columns: 3, hyphens: 'yes' });
    const { look: seen } = await loadLook(local, 'a');
    expect(seen).toMatchObject({ lines: 'airy', colour: defaultLook().colour, font: defaultLook().font, columns: defaultLook().columns, hyphens: defaultLook().hyphens });
    expect(seen.size).toBeGreaterThanOrEqual(12);
    expect(seen.size).toBeLessThanOrEqual(36);
    await local.set('reading-look', 'nonsense');
    expect((await loadLook(local, 'a')).look).toEqual(defaultLook());
  });
});

describe('what a chapter gets', () => {
  const css = (change: Partial<Look>): string => chapterStyles(look(change), 'https://bard.test/fonts/').join('\n');
  it('size, lines, edges, hyphens and font', () => {
    expect(css({ size: 21 })).toContain('21px');
    expect(css({ lines: 'airy' })).toContain('1.85');
    expect(css({ align: 'left' })).toMatch(/--bard-align:\s*(left|start)/);
    expect(css({ hyphens: false })).toMatch(/hyphens:\s*(none|manual)/);
    expect(css({ font: 'atkinson' })).toContain('https://bard.test/fonts/atkinson');
    expect(css({ font: 'book' })).not.toContain('https://bard.test');
  });
});

it('the page\'s colour also in what the book writes before and after', () => {
  const after = chapterStyles(look(), '')[1];
  const rule = after.split('\n').find((l) => l.includes('::before'))!;
  for (const part of ['::after', 'color:inherit !important', '-webkit-text-fill-color:currentcolor !important']) expect(rule).toContain(part);
});

describe("the book's own style sheets follow it", () => {
  const seen = (css: string): string => rewriteCss(css, (u) => u).replace(/\s+/g, '');
  it.each([
    ['p{font-size:14px}', '0.875rem'],
    ['p{font-size:12pt}', '1rem'],
    ['p{font:italic 14px/1.5 serif}', '0.875rem/1.5'],
    ['p{font-size:x-large}', '1.5rem'],
    ['p::first-letter{color:#111;background-color:#fff;font-size:2em}', 'p::first-letter{--bard-own:#111;--bard-own:#fff;font-size:2em}'],
    ['p:first-line, a { border:0; color : red }', 'border:0;--bard-own:red'],
    ['p{text-align:justify}', 'var(--bard-align,justify)'],
  ])('%s', (css, part) => expect(seen(css)).toContain(part));
  it.each(['p{font-size:1.2em}', 'h1{text-align:center}', 'p.first-letter{color:red}', 'p{margin:14px}'])('%s stays', (css) => expect(seen(css)).toBe(css.replace(/\s+/g, '')));
});
