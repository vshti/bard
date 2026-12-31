import { expect, test } from 'vitest';
import { changeSound, effectsOf, mergeSounds, NO_SOUNDS, parseSounds, soundsOf, speedStep } from '../../../src/core/library/bookSound';

const at = (s: number): Date => new Date(1_800_000_000_000 + s * 1000);

test('two devices change different things of one book, and both stay; of the same thing the later one', () => {
  const base = changeSound(NO_SOUNDS, 'b', { skipSilence: true }, at(0));
  const phone = changeSound(base, 'b', { volumeBoost: true, skipSilence: false }, at(1));
  const tablet = changeSound(base, 'b', { along: 1.2, listen: 1.5, skipSilence: true }, at(2));
  const both = mergeSounds(phone, tablet);
  expect(soundsOf(both)).toEqual({ b: { skipSilence: false, volumeBoost: true, listen: 1.5, along: 1.2 } });
  expect(JSON.stringify(mergeSounds(tablet, phone))).toBe(JSON.stringify(both));
});

test('at the same moment both devices pick the same', () => {
  const [a, b] = [changeSound(NO_SOUNDS, 'b', { along: 1 }, at(0)), changeSound(NO_SOUNDS, 'b', { along: 2 }, at(0))];
  expect(mergeSounds(a, b)).toEqual(mergeSounds(b, a));
});

test('a slow clock does not lose a change, and what stays the same keeps its time', () => {
  const first = changeSound(NO_SOUNDS, 'b', { volumeBoost: true }, at(100));
  const second = changeSound(first, 'b', { volumeBoost: false }, at(0));
  expect(soundsOf(mergeSounds(first, second))).toEqual({ b: { volumeBoost: false } });
  expect(changeSound(first, 'b', { volumeBoost: true }, at(200))).toEqual(first);
});

test('reads its own text, drops what is malformed, and leaves a newer one alone', () => {
  const good = changeSound(NO_SOUNDS, 'b', { listen: 1.5, skipSilence: true }, at(0));
  expect(parseSounds(JSON.stringify(good))).toEqual(good);
  const when = at(0).toISOString();
  const odd = { schemaVersion: 1, books: { b: { listen: { at: when, to: 90 }, along: { at: 'x', to: 1 }, volumeBoost: { at: when, to: true }, other: 1 }, c: null, d: { skipSilence: { at: when, to: 1 } } } };
  expect(soundsOf(parseSounds(JSON.stringify(odd)) as typeof good)).toEqual({ b: { volumeBoost: true } });
  expect(parseSounds('{"schemaVersion":2}')).toBe('newer');
  expect([parseSounds('nonsense'), parseSounds('null'), parseSounds('{"schemaVersion":1}')]).toEqual([null, null, null]);
});

test('without a choice of its own a book has what Settings says', () => {
  const usual = { skipSilence: true, volumeBoost: false };
  expect(effectsOf(undefined, usual)).toEqual({ ...usual, calmLoud: false });
  expect(effectsOf({ skipSilence: false, calmLoud: true }, usual)).toEqual({ skipSilence: false, volumeBoost: false, calmLoud: true });
  expect([speedStep(1.25), speedStep(9), speedStep(0)]).toEqual([1.3, 3, 0.5]);
});
