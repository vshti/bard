import { expect, test } from 'vitest';
import { Calm } from '../../../src/core/media/calm';

const RATE = 44_100;
/** Noise of this loudness, the same in both channels. `CalmTest.kt` has the same numbers. */
function noise(db: number, seconds: number, seed = 7): Float32Array {
  let s = seed;
  const peak = 10 ** (db / 20) * Math.sqrt(3);
  return Float32Array.from({ length: RATE * seconds }, () => (((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 30) - 1) * peak);
}
const loudness = (x: Float32Array): number => 10 * Math.log10(x.reduce((sum, v) => sum + v * v, 0) / x.length);
function played(x: Float32Array, on = true, calm = new Calm(RATE)): Float32Array {
  const out = [new Float32Array(x.length), new Float32Array(x.length)];
  // In pieces, as they come.
  for (let i = 0; i < x.length; i += 1000) calm.process([x.subarray(i, i + 1000), x.subarray(i, i + 1000)], out.map((o) => o.subarray(i, i + 1000)), on);
  expect(out[0]).toEqual(out[1]);
  return out[0]!;
}

test('sound as loud as speech, and quieter, is left as it is', () => {
  for (const db of [-40, -23, -20]) {
    const x = noise(db, 2);
    expect(played(x)).toEqual(x);
  }
});

test.each([[-12, -15.3], [-8, -14.7], [-5, -14.2]])('a scene of %i dB comes down to %f', (from, to) => {
  const out = played(noise(from, 3));
  expect(loudness(out.subarray(RATE))).toBeCloseTo(to, 0);
});

test('after a loud scene the speech is itself again, without a jump', () => {
  const calm = new Calm(RATE);
  played(noise(-8, 2), true, calm);
  const speech = noise(-22, 8);
  const out = played(speech, true, calm);
  const gains = [...out].map((v, i) => v / speech[i]!).filter(Number.isFinite);
  expect(gains[10]).toBeLessThan(0.6);
  expect(gains.at(-1)).toBeCloseTo(1, 3);
  const steps = gains.slice(1).map((g, i) => Math.abs(g - gains[i]!));
  expect(steps.reduce((a, b) => Math.max(a, b))).toBeLessThan(0.001);
});

test('switched off it changes nothing', () => {
  const x = noise(-6, 1);
  expect(played(x, false)).toEqual(x);
});
