// @vitest-environment jsdom
/**
 * Task 15: cover tint (plan Task 15, Step 1).
 *
 * `dominantColors` buckets pixels at 4 bits per channel and ignores
 * near-black / near-white noise; `applyTint` publishes the result as
 * `--tint-1` / `--tint-2` on `:root` for the immersive radial background.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TINT, applyTint, dominantColors, tintFromColors, tintOfBlob } from '../../src/ui/theme/coverTint';

function rgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function distance(a: string, b: string): number {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

/** w*h pixels: `coloredCount` of them #2b5876, the rest pure white. */
function synthetic(coloredCount: number, total = 100): Uint8ClampedArray {
  const px = new Uint8ClampedArray(total * 4);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    if (i < coloredCount) {
      px[o] = 0x2b;
      px[o + 1] = 0x58;
      px[o + 2] = 0x76;
    } else {
      px[o] = 255;
      px[o + 1] = 255;
      px[o + 2] = 255;
    }
    px[o + 3] = 255;
  }
  return px;
}

function solid(r: number, g: number, b: number, total = 16): Uint8ClampedArray {
  const px = new Uint8ClampedArray(total * 4);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    px[o] = r;
    px[o + 1] = g;
    px[o + 2] = b;
    px[o + 3] = 255;
  }
  return px;
}

describe('dominantColors', () => {
  it('a 70% #2b5876 + 30% white image has primary within distance 16 of #2b5876', () => {
    const { primary } = dominantColors(synthetic(70));
    expect(distance(primary, '#2b5876')).toBeLessThanOrEqual(16);
  });

  it('picks the more frequent of two dominant colors', () => {
    // 60 red, 40 blue — red wins; both survive the near-black/white filter.
    const px = new Uint8ClampedArray(100 * 4);
    for (let i = 0; i < 100; i++) {
      const o = i * 4;
      const [r, g, b] = i < 60 ? [200, 30, 30] : [30, 30, 200];
      px[o] = r;
      px[o + 1] = g;
      px[o + 2] = b;
      px[o + 3] = 255;
    }
    const { primary, secondary } = dominantColors(px);
    expect(distance(primary, '#c81e1e')).toBeLessThanOrEqual(16);
    expect(distance(secondary, '#1e1ec8')).toBeLessThanOrEqual(16);
  });

  it('ignores near-black and near-white pixels', () => {
    // All noise (black / near-white) → the default tint pair, not noise.
    expect(dominantColors(solid(0, 0, 0))).toEqual(DEFAULT_TINT);
    expect(dominantColors(solid(255, 254, 253))).toEqual(DEFAULT_TINT);
    // A single real pixel among noise still yields that color.
    const px = solid(10, 10, 10, 50);
    px[0] = 0x2b;
    px[1] = 0x58;
    px[2] = 0x76;
    expect(distance(dominantColors(px).primary, '#2b5876')).toBeLessThanOrEqual(16);
  });

  it('handles an empty buffer without throwing', () => {
    expect(dominantColors(new Uint8ClampedArray(0))).toEqual(DEFAULT_TINT);
  });
});

describe('applyTint', () => {
  it('sets --tint-1 and --tint-2 on :root', () => {
    applyTint({ primary: '#123456', secondary: '#654321' });
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--tint-1')).toBe('#123456');
    expect(root.style.getPropertyValue('--tint-2')).toBe('#654321');
  });

  it('falls back to the default tint for invalid colors', () => {
    applyTint({ primary: 'not-a-color', secondary: '#654321' });
    const root = document.documentElement;
    // One valid, one invalid: only the valid one is applied. Plan 1.2 Task 11:
    // both are published adjusted for contrast.
    expect(root.style.getPropertyValue('--tint-1')).toBe(adjustTint(DEFAULT_TINT.primary));
    expect(root.style.getPropertyValue('--tint-2')).toBe(adjustTint('#654321'));
  });
});
// ------------------------------------------------------------------ plan 1.2 Task 11

import { adjustTint, contrastRatio, tintFromColors, placeholderTint } from '../../src/ui/theme/coverTint';

function hueOfHex(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

function mix(parts: Array<[string, number]>): Uint8ClampedArray {
  const total = parts.reduce((n, [, c]) => n + c, 0);
  const px = new Uint8ClampedArray(total * 4);
  let i = 0;
  for (const [hex, count] of parts) {
    const [r, g, b] = rgb(hex);
    for (let k = 0; k < count; k++, i++) {
      px[i * 4] = r;
      px[i * 4 + 1] = g;
      px[i * 4 + 2] = b;
      px[i * 4 + 3] = 255;
    }
  }
  return px;
}

describe('cover tint (plan 1.2 Task 11)', () => {
  it('dominantColors picks the vibrant swatch as accent and skips greys', () => {
    // Mostly grey stone, a muted brown, and a small vivid orange title.
    const c = dominantColors(mix([['#808080', 60], ['#6b4f3a', 30], ['#ff6a00', 10]]));
    expect(distance(c.primary, '#6b4f3a')).toBeLessThan(16); // grey skipped
    expect(distance(c.accent, '#ff6a00')).toBeLessThan(16);
  });

  it('a greyscale cover falls back to the placeholder hue', () => {
    const c = dominantColors(mix([['#808080', 50], ['#404040', 50]]), 'book-42');
    expect(c).toEqual(placeholderTint('book-42'));
  });

  it('adjusted tints keep 4.5:1 contrast with --tint-on for 20 sample colours', () => {
    const samples = [
      '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ffffff', '#000000', '#808080', '#ffa500',
      '#2b5876', '#4e4376', '#f5deb3', '#8b4513', '#e6e6fa', '#20b2aa', '#ff69b4', '#556b2f', '#b0e0e6', '#c0ffee',
    ];
    for (const hex of samples) {
      const t = tintFromColors({ primary: hex, secondary: hex, accent: hex });
      expect(contrastRatio(t.on, t.tint1)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.on, t.tint2)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.accentOn, t.accent)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('adjusting keeps the hue and clamps saturation and lightness', () => {
    const out = adjustTint('#ff6a00');
    expect(Math.abs(hueOfHex(out) - hueOfHex('#ff6a00'))).toBeLessThan(4);
    expect(out).not.toBe('#ff6a00');
  });

  it('applyTint publishes the accent and the text colour', () => {
    applyTint({ primary: '#2b5876', secondary: '#4e4376', accent: '#ff6a00' });
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--tint-accent')).toMatch(/^#[0-9a-f]{6}$/);
    expect(style.getPropertyValue('--tint-on')).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('tintOfBlob (plan 3.3)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives the colours the player shows for that cover', async () => {
    const data = synthetic(70);
    vi.stubGlobal('createImageBitmap', async () => ({ close() {} }));
    vi.stubGlobal('OffscreenCanvas', class { getContext = () => ({ drawImage() {}, getImageData: () => ({ data }) }); });
    expect(await tintOfBlob(new Blob(), 'b1')).toEqual(tintFromColors(dominantColors(data, 'b1')));
  });

  it('is null for a picture that cannot be read', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('no picture')));
    vi.stubGlobal('OffscreenCanvas', class {});
    expect(await tintOfBlob(new Blob())).toBeNull();
  });
});
