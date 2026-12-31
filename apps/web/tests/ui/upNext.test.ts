/** The "Up next" list as it shows, and which books are kept on the device by themselves. */
import { describe, expect, it } from 'vitest';
import { currentBooks, MOST } from '../../src/app/keepCurrent';
import { addUpNext, NOTHING_NEXT } from '../../src/core/library/upNext';
import { PAUSED, READING, STOPPED, WANT, type Status } from '../../src/core/hardcover/types';
import type { ProgressRecord } from '../../src/ui/stores/app';
import { upNextBooks } from '../../src/ui/upNext';
import { nestedIndex, nestedLibrary, rec } from './nestedFixture';

const state = (...records: ProgressRecord[]) => ({
  library: structuredClone(nestedLibrary()),
  index: nestedIndex(),
  progress: Object.fromEntries(records.map((r) => [r.bookId, r])),
});
const HOUR = 3_600_000;
const day = (n: number): string => `2026-12-${String(n).padStart(2, '0')}T00:00:00Z`;

describe('the books that are next', () => {
  const list = addUpNext(NOTHING_NEXT, ['thaw', 'kindling', 'lantern', 'gone'], new Date(day(10)));
  const shown = (...records: ProgressRecord[]) => upNextBooks(state(...records), list).map((b) => b.id);

  it('without those that the library lacks', () => expect(shown()).toEqual(['thaw', 'kindling', 'lantern']));

  it('one leaves once it is well under way or finished, not when it was only looked into', () => {
    expect(shown(rec('thaw', 0.2 * HOUR, false, day(11)), rec('kindling', 1000, false, day(11)), rec('lantern', HOUR, true, day(11)))).toEqual(['kindling']);
  });

  it('one that was begun or finished before it was put there stays', () => {
    expect(shown(rec('thaw', 0.5 * HOUR, false, day(9)), rec('lantern', HOUR, true, day(9)))).toEqual(['thaw', 'kindling', 'lantern']);
  });
});

describe('the books kept on the device', () => {
  const now = Date.parse(day(20));
  const kept = (s: ReturnType<typeof state>, status: Record<string, Status> = {}) => currentBooks(s, (id) => status[id], now).map((b) => b.id);

  it('those under way, the last used first; not what was only tried, finished, or left long ago', () => {
    const s = state(
      rec('thaw', 0.5 * HOUR, false, day(5)),
      rec('kindling', 0.5 * HOUR, false, day(6)),
      rec('lantern', 1000, false, day(7)),
      rec('frost', HOUR, true, day(8)),
    );
    expect(kept(s)).toEqual(['kindling', 'thaw']);
    s.progress.thaw!.updatedAt = '2026-10-01T00:00:00Z';
    expect(kept(s)).toEqual(['kindling']);
  });

  it('not one that is paused or given up on Hardcover', () => {
    const s = state(...['thaw', 'kindling', 'lantern', 'frost'].map((id) => rec(id, 0.5 * HOUR)));
    expect(kept(s, { thaw: PAUSED, kindling: STOPPED, lantern: READING, frost: WANT }).sort()).toEqual(['frost', 'lantern']);
  });

  it('no more than five', () => {
    const s = state();
    for (let i = 1; i <= 9; i++) {
      s.library.books[`b${i}`] = { ...s.library.books.thaw!, id: `b${i}` };
      s.progress[`b${i}`] = rec(`b${i}`, 0.5 * HOUR, false, day(i));
    }
    expect(kept(s)).toEqual(['b9', 'b8', 'b7', 'b6', 'b5']);
    expect(MOST).toBe(5);
  });
});
