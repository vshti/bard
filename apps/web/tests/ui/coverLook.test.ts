/** Plan 4.1 Task 5: what the edges of a cover say. Decoding itself is covered in tests/e2e/covers.spec.ts. */
import { expect, it } from 'vitest';
import { lookOf } from '../../src/ui/coverLook';

type Rgba = [number, number, number, number];
const RED: Rgba = [255, 0, 0, 255];
const BLUE: Rgba = [0, 0, 255, 255];
const WHITE: Rgba = [255, 255, 255, 255];
const CLEAR: Rgba = [0, 0, 0, 0];

/** Pixels as a canvas gives them. */
function pixels(width: number, height: number, at: (x: number, y: number) => Rgba) {
  const data: number[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.push(...at(x, y));
  return { width, height, data: new Uint8ClampedArray(data) };
}

it('a tall cover gives its left and right edges, and the shape of the image itself', () => {
  const small = pixels(4, 6, (x) => (x === 0 ? RED : x === 3 ? BLUE : WHITE));
  expect(lookOf({ width: 1000, height: 1500 }, small)).toEqual({ ratio: 1000 / 1500, sides: ['#ff0000', '#0000ff'] });
});

it('a wide or square one gives its top and bottom', () => {
  const small = pixels(6, 6, (_, y) => (y === 0 ? RED : y === 5 ? BLUE : WHITE));
  expect(lookOf({ width: 160, height: 90 }, small).sides).toEqual(['#ff0000', '#0000ff']);
  expect(lookOf({ width: 100, height: 100 }, small).sides).toEqual(['#ff0000', '#0000ff']);
});

it('an edge of several colours is their mean, and see-through parts do not count', () => {
  const small = pixels(2, 4, (x, y) => (x === 1 ? CLEAR : y < 2 ? RED : y === 2 ? BLUE : CLEAR));
  expect(lookOf({ width: 2, height: 4 }, small).sides).toEqual(['#aa0055', 'transparent']);
});
