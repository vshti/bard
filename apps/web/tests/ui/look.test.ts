/** Plans 4.2 and 4.3.1: how the page looks: what is kept, and what a chapter gets of it. */
import { describe, expect, it } from 'vitest';
import {
  chapterStyles, columnsAt, defaultLook, draw, dropOwnLook, fitHeight, fitPage, fitted, LIMITS, loadLook, resetTab, saveLook, TABS, type Look, type NumberKey,
} from '../../src/ui/reader/look';
import { rewriteCss } from '../../src/core/reading/css';
import { Kv } from '../fakes/kv';

const look = (change: Partial<Look> = {}): Look => ({ ...defaultLook(), ...change });

describe('what is kept', () => {
  it('one look for all books, and one of its own for a book that has it', async () => {
    const local = new Kv();
    expect(await loadLook(local, 'a')).toEqual({ look: defaultLook(), own: false });
    await saveLook(local, 'a', look({ size: 22 }), false);
    await saveLook(local, 'b', look({ theme: 'sepia', paragraph: 0.6 }), true);
    expect(await loadLook(local, 'c')).toEqual({ look: look({ size: 22 }), own: false });
    expect(await loadLook(local, 'b')).toEqual({ look: look({ theme: 'sepia', paragraph: 0.6 }), own: true });
    expect(await dropOwnLook(local, 'b')).toEqual(look({ size: 22 }));
    expect(await loadLook(local, 'b')).toEqual({ look: look({ size: 22 }), own: false });
  });

  it.each([
    ['night', 'dark', 'bard'],
    ['black', 'dark', 'quiet'],
    ['sepia', 'light', 'sepia'],
    ['white', 'light', 'bard'],
  ])('the words of 4.2 as numbers: %s', async (colour, mode, theme) => {
    const local = new Kv();
    await local.set('reading-look', { size: 21, colour, lines: 'airy', margins: 'wide', font: 'literata', columns: 1 });
    expect((await loadLook(local, 'a')).look).toEqual(look({ size: 21, mode: mode as Look['mode'], theme, lines: 1.85, left: 38, right: 38, gap: 76, font: 'literata', columns: 1 }));
  });

  it("an old look of one book doesn't take up what is new in that of all", async () => {
    const local = new Kv();
    await local.set('reading-look/a', { size: 21, colour: 'white', lines: 'normal', margins: 'normal' });
    await saveLook(local, 'b', look({ weight: 700, top: 144, letters: 2 }), false);
    expect(await loadLook(local, 'a')).toEqual({ look: look({ size: 21, mode: 'light', gap: 52 }), own: true });
  });

  it('a damaged value falls back alone', async () => {
    const local = new Kv();
    await local.set('reading-look', { v: 2, ...look({ lines: 1.85 }), size: 400, mode: 'pink', font: 7, columns: 9, hyphens: 'yes', left: null, clock: 24, weight: NaN, theme: 5 });
    const { look: seen } = await loadLook(local, 'a');
    expect(seen).toEqual(look({ lines: 1.85, size: LIMITS.size.to, columns: 4 }));
    for (const broken of ['nonsense', 7, null, []]) {
      await local.set('reading-look', broken);
      expect((await loadLook(local, 'a')).look).toEqual(defaultLook());
    }
    await local.set('reading-look', { colour: 'constructor', lines: '__proto__', margins: 3 });
    expect((await loadLook(local, 'a')).look).toEqual(defaultLook());
  });

  it('a font of the reader stays chosen while its files are away', async () => {
    const local = new Kv();
    await saveLook(local, 'a', look({ font: 'own-garamond' }), false);
    expect((await loadLook(local, 'a')).look.font).toBe('own-garamond');
  });

  it('steps stay on the grid and within the limits', () => {
    expect(fitted('lines', 1.62)).toBe(1.6);
    expect(fitted('lines', 0.1 + 0.2 + 1.35)).toBe(1.65);
    expect(fitted('top', 999)).toBe(144);
    for (const key of Object.keys(LIMITS) as NumberKey[]) {
      const value = defaultLook()[key];
      if (value !== null) expect(fitted(key, value), key).toBe(value);
    }
  });

  it('every setting belongs to one tab, whose reset sets it back', () => {
    const all = Object.values(TABS).flat();
    expect([...all].sort()).toEqual(Object.keys(defaultLook()).sort());
    const changed = look({ size: 30, top: 0 });
    expect(resetTab(changed, 'font')).toEqual(look({ top: 0 }));
  });
});

describe('what a chapter gets', () => {
  const css = (change: Partial<Look>, more = {}): string => chapterStyles(draw(look(change), more), 'https://bard.test/fonts/').join('\n');
  it('size, lines, edges, hyphens and font', () => {
    expect(css({ size: 21 })).toContain('21px');
    expect(css({ size: 10, least: 14 })).toContain('font-size:14px');
    expect(css({ lines: 1.85 })).toContain('line-height:1.85');
    expect(css({ align: 'left' })).toMatch(/--bard-align:\s*(left|start)/);
    expect(css({ hyphens: false })).toMatch(/hyphens:\s*(none|manual)/);
    expect(css({ font: 'atkinson' })).toContain('https://bard.test/fonts/atkinson');
    expect(css({ font: 'book' })).not.toContain('https://bard.test');
    expect(css({ code: 'fira-code' })).toContain('fonts/fira-code');
  });
  it('spacing only where it was chosen', () => {
    const plain = css({});
    for (const word of ['word-spacing', 'letter-spacing', 'text-indent', 'font-weight', 'invert(']) expect(plain).not.toContain(word);
    expect(css({ words: 2, letters: -0.5, paragraph: 0, indent: 1.5, weight: 500 })).toMatch(/font-weight:500[^]*font-weight:800[^]*word-spacing:2px[^]*letter-spacing:-0.5px[^]*margin-top:0em[^]*text-indent:1.5em/);
  });
  it("the book's own colours, and pictures turned round on a dark page only", () => {
    expect(css({ bookColours: true })).not.toContain('body *:not(svg,svg *,math,math *){color:inherit');
    expect(css({ invert: true })).toContain('invert(1)');
    expect(css({ invert: true, mode: 'light' })).not.toContain('invert(1)');
    expect(css({ mode: 'auto' }, { prefersDark: false })).toContain('color-scheme:light');
    expect(css({ mode: 'auto' }, { prefersDark: true })).toContain('color-scheme:dark');
  });
  it("a file's own name never gets into the style sheet", () => {
    const own = [{ id: 'own-x', name: '";}body{display:none}', faces: [{ url: 'blob:x', weight: 400, italic: false, variable: false }] }];
    expect(css({ font: 'own-x' }, { own })).toContain('"Bard Own 0"');
    expect(css({ font: 'own-x' }, { own })).not.toContain('display:none');
  });
});

describe('the page', () => {
  it('has text left whatever the margins say', () => {
    for (const [width, height] of [[320, 480], [390, 844], [844, 390], [1280, 800], [2400, 1300]] as const) {
      for (const size of [8, 18, 72]) {
        for (const m of [0, 26, 144]) {
          for (const columns of [1, 2, 4]) {
            const l = look({ size, left: m, right: m, top: m, bottom: m, columns, gap: 200 });
            const f = fitPage(l, width, height);
            const text = width - f.pad.left - f.pad.right - 2 * f.gap - (f.columns - 1) * f.gap;
            expect(text / f.columns, `${width} ${size} ${m} ${columns}`).toBeGreaterThanOrEqual(39);
            // Pages that touch count each other's edge.
            expect(f.gap).toBeGreaterThanOrEqual(4);
            const h = fitHeight(l, height);
            expect(height - h.top - h.bottom).toBeGreaterThanOrEqual(Math.min(height - 40, 3 * size * l.lines) - 1);
          }
        }
      }
    }
  });
  it('has room for the lines above and below it', () => {
    const none = { top: 0, bottom: 0 };
    expect(fitHeight(look(none), 800)).toEqual({ top: 0, bottom: 40 });
    expect(fitHeight(look({ ...none, head: true }), 800)).toEqual({ top: 40, bottom: 40 });
    expect(fitHeight(look({ ...none, progress: 'off', pagesLeft: false }), 800)).toEqual(none);
    expect(fitHeight(look({ size: 72 }), 360)).toEqual({ top: 0, bottom: 40 });
    expect(fitHeight(look(), 800)).toEqual({ top: 64, bottom: 44 });
  });
  it('columns only where they fit', () => {
    expect(columnsAt({ columns: 4, size: 18 }, 390, 844)).toBe(1);
    expect(columnsAt({ columns: 4, size: 18 }, 1000, 1200)).toBe(1);
    expect(columnsAt({ columns: 4, size: 18 }, 1000, 700)).toBe(3);
    expect(columnsAt({ columns: 2, size: 18 }, 2000, 1000)).toBe(2);
    expect(columnsAt({ columns: 4, size: 18 }, 2000, 1000)).toBe(4);
    expect(columnsAt({ columns: 4, size: 40 }, 1200, 800)).toBe(2);
  });
});

it('the page\'s colour also in what the book writes before and after', () => {
  const after = chapterStyles(draw(look()), '')[1];
  const rule = after.split('\n').find((l) => l.includes('::before'))!;
  for (const part of ['::after', 'color:inherit !important', '-webkit-text-fill-color:currentcolor !important']) expect(rule).toContain(part);
});

describe("the book's own style sheets follow it", () => {
  const seen = (css: string): string => rewriteCss(css, (u) => u).replace(/\s+/g, '');
  it.each([
    ['p{font-size:14px}', '0.875rem'],
    ['p{font-size:12pt}', '1rem'],
    ['p{font:italic 14px/1.5 serif}', 'font:italicmax(var(--bard-least,0px),0.875rem)/1.5'],
    ['p{font-size:x-large}', '1.5rem'],
    ['p::first-letter{color:#111;background-color:#fff;font-size:2em}', 'p::first-letter{--bard-own:#111;--bard-own:#fff;font-size:2em}'],
    ['p:first-line, a { border:0; color : red }', 'border:0;--bard-own:red'],
    ['p{text-align:justify}', 'var(--bard-align,justify)'],
    ['p{font:8px serif}', 'font:max(var(--bard-least,0px),0.5rem)serif'],
    ['p{font-size:smaller}', 'max(var(--bard-least,0px),.83em)'],
    ['p{font-size:.7em}', 'max(var(--bard-least,0px),.7em)'],
    ['p{font-size:80%!important}', 'max(var(--bard-least,0px),80%)!important'],
  ])('%s', (css, part) => expect(seen(css)).toContain(part));
  it.each(['p{font-size:1.2em}', 'h1{text-align:center}', 'p.first-letter{color:red}', 'p{margin:14px}', 'p{font-size:120%}', 'p{font-size:0%}', 'p{font-size:.0em}'])('%s stays', (css) => expect(seen(css)).toBe(css.replace(/\s+/g, '')));
});

describe('the spoken sentence (plan 6.2)', () => {
  const css = (change: Partial<ReturnType<typeof look>>, eInk = false): string => chapterStyles(draw(look(change), { eInk }), '')[1];
  it('shaded, coloured or plain, and the rest faint only when asked for', () => {
    expect(css({})).toMatch(/bard-spoken\)\{background-color/);
    expect(css({ voiceColour: 'text' })).toMatch(/bard-spoken\)\{color:#/);
    expect(css({ voiceMark: false })).not.toContain('bard-spoken');
    expect(css({})).not.toContain('bard-dim');
    // Paused, the marked sentence stays as it is without dimming.
    expect(css({ voiceDim: true })).toMatch(/\n::highlight\(bard-spoken\)\{background-color:[^}]*\}\nhtml\[data-bard-dim\]::highlight/);
    expect(css({ voiceDim: true, voiceMark: false })).toMatch(/data-bard-dim\] \*::highlight\(bard-spoken\)\{color:#\w+;[^}]*;background-color:#/);
    expect(css({ voiceDim: true })).toMatch(/html\[data-bard-dim\] body a\{color:color-mix/);
    // The book's own colours stand on every element.
    expect(css({ voiceDim: true, bookColours: true })).toMatch(/html\[data-bard-dim\] body \*/);
  });
  it('an e-ink screen has a line, and no faint words', () => {
    const ink = css({ voiceColour: 'text', voiceDim: true }, true);
    expect(ink).toContain('::highlight(bard-spoken){text-decoration:underline 2px}');
    expect(ink).not.toContain('bard-dim');
  });
});

describe('on an e-ink screen (plan 4b)', () => {
  it('black on white whatever was chosen, or the other way round, and that choice stays', () => {
    const mine = look({ theme: 'sepia', animate: true, bookColours: true, lineOpacity: 0.4 });
    const day = draw(mine, { eInk: true });
    expect(day).toMatchObject({ theme: 'sepia', animate: false, bookColours: false, lineOpacity: 1, dark: false, colours: { bg: '#ffffff', fg: '#000000' } });
    expect(draw({ ...mine, inkNight: true }, { eInk: true })).toMatchObject({ dark: true, colours: { bg: '#000000', fg: '#ffffff' } });
    expect(draw(mine)).toMatchObject({ animate: true, bookColours: true, lineOpacity: 0.4 });
  });
  it('a line marks links and the spoken sentence, not a shade', () => {
    const [, ink] = chapterStyles(draw(look(), { eInk: true }), '');
    expect(ink).toContain('::highlight(bard-spoken){text-decoration:underline 2px}');
    expect(ink).toMatch(/a\[href\][^}]*text-decoration:underline !important/);
    expect(chapterStyles(draw(look()), '')[1]).toContain('color-mix');
  });
});
