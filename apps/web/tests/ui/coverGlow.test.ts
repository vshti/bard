import { describe, expect, it } from 'vitest';
import { glowColors } from '../../src/ui/theme/coverGlow';
import { contrastRatio } from '../../src/ui/theme/coverTint';

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const cover = (...parts: Array<[string, number]>): Uint8ClampedArray =>
  new Uint8ClampedArray(parts.flatMap(([hex, count]) => Array.from({ length: count }, () => [...rgb(hex), 255]).flat()));

function hue(hex: string): number {
  const [r, g, b] = rgb(hex);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  return (60 * (max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4) + 360) % 360;
}
const near = (a: string, b: string): boolean => {
  const d = Math.abs(hue(a) - hue(b));
  return Math.min(d, 360 - d) < 12;
};

describe('the colours that stand out on a cover', () => {
  it('the one that covers most leads, and the next one follows', () => {
    const [first, second] = glowColors(cover(['#8a1a6c', 60], ['#3b8fd6', 25], ['#ffffff', 15]));
    expect(near(first!, '#8a1a6c')).toBe(true);
    expect(near(second!, '#3b8fd6')).toBe(true);
  });

  it('teal letters on a grey and white cover are its colour', () => {
    const colours = glowColors(cover(['#f2f2f2', 45], ['#4a4745', 45], ['#1391ad', 10]));
    expect(colours).toHaveLength(1);
    expect(near(colours[0]!, '#1391ad')).toBe(true);
  });

  it('shades of one colour are one', () => {
    expect(glowColors(cover(['#701010', 30], ['#c02020', 30], ['#e04838', 30]))).toHaveLength(1);
  });

  it('a red on both sides of 0 degrees stays red', () => {
    expect(near(glowColors(cover(['#c01028', 50], ['#c02010', 50]))[0]!, '#c01010')).toBe(true);
  });

  it('a cover without colour gives a grey', () => {
    for (const pixels of [cover(['#808080', 50], ['#101010', 50]), new Uint8ClampedArray(0)]) {
      const colours = glowColors(pixels);
      expect(colours).toHaveLength(1);
      expect(new Set(rgb(colours[0]!)).size).toBe(1);
    }
  });

  it('white text can be read on every colour', () => {
    for (const hex of ['#ffff00', '#00ff00', '#00ffff', '#ff8800', '#ff00ff', '#ffc0cb', '#0000ff']) {
      expect(contrastRatio('#ffffff', glowColors(cover([hex, 10]))[0]!), hex).toBeGreaterThanOrEqual(4.5);
    }
  });
});
