/** Plan 4.3.1: themes, each for a light and a dark page. */
import { describe, expect, it } from 'vitest';
import { cardOf, coloursOf, contrast, isNight, loadThemes, paletteNow, saveThemes, TEMPLATES, themeOf, THEMES, type Theme } from '../../src/ui/reader/themes';
import { Kv } from '../fakes/kv';

const all = [...THEMES, ...TEMPLATES.map((t, i): Theme => ({ id: `own-${i}`, name: '', ...t }))];

describe('themes', () => {
  it.each(all.flatMap((t) => [[t, true], [t, false]] as Array<[Theme, boolean]>))('$id can be read, night %s', (t, night) => {
    const { colours: c, dark } = paletteNow(t, night);
    expect(dark).toBe(night);
    expect(contrast(c.fg, c.bg)).toBeGreaterThanOrEqual(4.5);
    for (const on of [c.bg, c.bar]) {
      expect(contrast(c.dim, on)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.acc, on)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(c.on, c.acc)).toBeGreaterThanOrEqual(4.5);
  });
  it.each(all.flatMap((t) => [[t, true], [t, false]] as Array<[Theme, boolean]>))('$id can be read on a panel of any cover, night %s', (t, night) => {
    const { colours } = paletteNow(t, night);
    for (const cover of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#808080']) {
      const c = cardOf(colours, cover);
      for (const on of [c.head, c.foot, colours.bg]) for (const word of [c.ink, c.dim, c.acc]) expect(contrast(word, on)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.on, c.acc)).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('a page between light and dark takes less of the cover, and never reads worse for it', () => {
    for (let v = 0x50; v <= 0x90; v++) {
      const grey = `#${v.toString(16).repeat(3)}`;
      const c = coloursOf({ bg: grey, fg: '#ffffff', acc: '#ffcc00' });
      const least = Math.min(4.5, contrast(c.dim, c.bg), contrast(c.dim, c.bar)) - 0.01;
      for (const cover of ['#ffffff', '#000000']) {
        const k = cardOf(c, cover);
        for (const on of [k.head, k.foot]) for (const word of [k.ink, k.dim, k.acc]) expect(contrast(word, on)).toBeGreaterThanOrEqual(least);
      }
    }
  });
  it('names and ids are single, and an unknown one is the first', () => {
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
    expect(new Set(THEMES.map((t) => t.name)).size).toBe(THEMES.length);
    expect(themeOf('gone', [])).toBe(THEMES[0]);
  });
  it('as the device says, or as chosen', () => {
    expect([isNight('auto', true), isNight('auto', false), isNight('dark', false), isNight('light', true)]).toEqual([true, false, true, false]);
  });
  it("any colours of the reader's own still give links that show", () => {
    for (const bg of ['#777777', '#808080', '#ff0000', '#000000', '#ffffff']) {
      const c = coloursOf({ bg, fg: bg, acc: bg });
      expect(contrast(c.acc, c.bg), bg).toBeGreaterThanOrEqual(3);
      expect(contrast(c.ink, c.bar), bg).toBeGreaterThanOrEqual(4);
      expect(c.fg).toBe(bg);
    }
  });
});

it("the reader's own are kept; what is damaged is left out", async () => {
  const local = new Kv();
  const mine: Theme = { id: 'own-1', name: 'Dusk', light: { bg: '#ffffff', fg: '#111111', acc: '#0000ff' }, dark: { bg: '#111111', fg: '#eeeeee', acc: '#88aaff' } };
  await saveThemes(local, [mine]);
  expect(await loadThemes(local)).toEqual([mine]);
  await local.set('reading-themes', [null, 3, { ...mine, id: 'bard' }, { ...mine, dark: { bg: 'red;}' } }, { ...mine, id: 'own-2', extra: 1 }]);
  expect(await loadThemes(local)).toEqual([{ ...mine, id: 'own-2' }]);
  await local.set('reading-themes', 'x');
  expect(await loadThemes(local)).toEqual([]);
});
