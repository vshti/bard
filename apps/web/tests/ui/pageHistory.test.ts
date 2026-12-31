/** What a page finds again after the way back. */
import { expect, it } from 'vitest';
import { keep, kept, turnPage } from '../../src/ui/pageHistory';

it('a page that was left is where it was after Back, and new when it is opened again', () => {
  expect(turnPage('#/settings', 30)).toBe(0);
  expect(turnPage('#/', 0)).toBe(30); // the page it starts with
  turnPage('#/library', 0);
  keep('kind', 'year');
  expect(turnPage('#/book/a', 640)).toBe(0);
  expect(kept('kind', 'week')).toBe('week');
  expect(turnPage('#/book/b', 200)).toBe(0);
  expect(turnPage('#/book/a', 90)).toBe(200);
  expect(turnPage('#/library', 0)).toBe(640);
  expect(kept('kind', 'week')).toBe('year');
  turnPage('#/settings', 640);
  turnPage('#/downloads', 0);
  expect(turnPage('#/library', 0)).toBe(0);
  expect(kept('kind', 'week')).toBe('week');
});
