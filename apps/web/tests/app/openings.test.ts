/** What a start does behind the page waits while a book is being opened, and for a moment after. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { createKeptLooks } from '../../src/app/keptLooks';
import { createOpenings } from '../../src/app/openings';
import { createShownBooks } from '../../src/app/shownBooks';
import { coverLooks, coverUrls } from '../../src/ui/stores/app';
import { Kv } from '../core/player/placeDevices';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const isOver = async (waits: Promise<void>, ms: number): Promise<boolean> => {
  let over = false;
  void waits.then(() => (over = true));
  await vi.advanceTimersByTimeAsync(ms);
  return over;
};

it('without an opening nothing waits', async () => {
  expect(await isOver(createOpenings().over(), 0)).toBe(true);
});

it('it waits for the opening, also for one that fails, and 3 s more', async () => {
  const openings = createOpenings();
  let fail!: (e: Error) => void;
  const opening = openings.during(() => new Promise<void>((_, reject) => (fail = reject)));
  const failed = expect(opening).rejects.toThrow('no');
  expect(await isOver(openings.over(), 5_000)).toBe(false);
  fail(new Error('no'));
  await failed;
  expect(await isOver(openings.over(), 2_900)).toBe(false);
  expect(await isOver(openings.over(), 200)).toBe(true);
});

it('an opening that never ends holds nothing up for more than 10 s', async () => {
  const openings = createOpenings();
  void openings.during(() => new Promise(() => {}));
  expect(await isOver(openings.over(), 9_900)).toBe(false);
  expect(await isOver(openings.over(), 200)).toBe(true);
});

it('what waits when Bard is taken down never starts', async () => {
  const openings = createOpenings();
  await openings.during(async () => {});
  const waits = openings.over();
  openings.stop();
  expect(await isOver(waits, 20_000)).toBe(false);
  expect(await isOver(openings.over(), 0)).toBe(false);
});

it('an earlier opening that ends does not end the wait for a later one', async () => {
  const openings = createOpenings();
  let end!: () => void;
  void openings.during(() => new Promise<void>((resolve) => (end = resolve)));
  void openings.during(() => new Promise(() => {}));
  end();
  expect(await isOver(openings.over(), 5_000)).toBe(false);
});

it('the looks of covers wait too', async () => {
  coverLooks.set({});
  const openings = createOpenings();
  const looks = createKeptLooks({ look: async () => ({ ratio: 1, sides: ['a', 'b'] }), local: new Kv(), ready: openings.over });
  await openings.during(async () => {});
  looks.showing([{ bookId: 'a', image: new Blob(['a']) }]);
  await vi.advanceTimersByTimeAsync(2_900);
  expect(get(coverLooks)).toEqual({});
  await vi.advanceTimersByTimeAsync(1_200);
  expect(get(coverLooks)).toHaveProperty('a');
});

it('so do the covers this device keeps', async () => {
  Object.assign(URL, { createObjectURL: () => 'blob:1' });
  coverUrls.set({});
  const openings = createOpenings();
  const books = createShownBooks({
    edits: { all: () => ({}), cover: async () => null } as never,
    covers: { kept: async () => new Blob(['a']) } as never,
    local: new Kv(),
    look: async () => null,
    ready: openings.over,
    onEditedCover: () => {},
  });
  books.setLibrary({ rootId: 'r', books: { a: { id: 'a', title: 'A', parts: [] } as never }, series: {}, top: [] });
  await openings.during(async () => {});
  void books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(2_900);
  expect(get(coverUrls)).toEqual({});
  await vi.advanceTimersByTimeAsync(300);
  expect(get(coverUrls)).toEqual({ a: 'blob:1' });
});
