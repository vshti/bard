import { expect, it } from 'vitest';
import { NO_KEYS, parseKeys, secretOf, type Keys } from '../../../src/core/explain/keys';

it.each<Keys>([
  NO_KEYS,
  { use: 'gemini', gemini: 'g' },
  { use: 'claude', claude: 'c' },
  { use: 'gemini', gemini: 'g', claude: 'c' },
  { use: 'claude', gemini: 'g', claude: 'c' },
])('comes back as it was kept: %o', (keys) => expect(parseKeys(secretOf(keys))).toEqual(keys));

it('Gemini’s alone is kept as before there was Claude, and what can’t be read is none', () => {
  expect(secretOf({ use: 'gemini', gemini: 'g' })).toBe('g');
  expect(parseKeys('{"use":"claude","gemini":"g"}')).toEqual({ use: 'gemini', gemini: 'g' });
  expect(parseKeys('{broken')).toEqual(NO_KEYS);
});
