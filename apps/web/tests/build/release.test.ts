/** The scripts that make a release (`.github/release`): plain Node, so they are tried here. */
import { expect, it } from 'vitest';
// @ts-expect-error it has no types
import { versionOf } from '../../../../.github/release/version.mjs';
// @ts-expect-error it has no types
import { keyOf, publicText } from '../../../../.github/release/sign.mjs';

it('names a version by its time, and a later one is higher', () => {
  const at = (iso: string): string => versionOf(Date.parse(iso) / 1_000);
  expect(at('2026-12-31T05:25:59Z')).toBe('26.1231.525');
  expect(at('2027-01-01T00:05:00Z')).toBe('27.101.5');
  const times = ['2026-12-31T23:59:00Z', '2027-01-01T00:00:00Z', '2027-01-01T01:00:00Z', '2027-01-31T10:00:00Z', '2027-02-01T09:00:00Z', '2027-10-01T00:00:00Z'];
  const numbers = times.map((t) => at(t).split('.').reduce((n: number, part: string) => n * 100_000 + Number(part), 0));
  expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
});

it('makes the same key of the same file and password, and another one of any other', () => {
  const key = (file: string, password: string): string => publicText(keyOf(Buffer.from(file), password));
  expect(key('a', 'b')).toBe(key('a', 'b'));
  expect(new Set([key('a', 'b'), key('a', 'c'), key('c', 'b')]).size).toBe(3);
  expect(() => key('a', '')).toThrow();
});
