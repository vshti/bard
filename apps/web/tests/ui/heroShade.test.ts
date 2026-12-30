import { expect, test } from 'vitest';
import { shadeFor } from '../../src/ui/theme/heroShade';

const picture = (...colours: Array<[number, number, number]>) => new Uint8ClampedArray(colours.flatMap((c) => [...c, 255]));
const luminance = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

test('white text can be read on a white picture', () => {
  const shade = shadeFor(picture(...Array(100).fill([255, 255, 255])));
  expect(1.05 / (luminance(1 - shade) + 0.05)).toBeGreaterThan(4.5);
});

test('a dark picture keeps its look, and a few bright spots say little', () => {
  const night = Array(98).fill([12, 18, 40]);
  expect(shadeFor(picture(...night, [255, 255, 255], [255, 255, 255]))).toBe(0.3);
  expect(shadeFor(picture(...Array(100).fill([230, 190, 90])))).toBeGreaterThan(0.3);
});
