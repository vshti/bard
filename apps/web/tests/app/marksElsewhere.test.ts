import { describe, expect, it, vi } from 'vitest';
import { takeMarks, type MarkThere } from '../../src/app/marksElsewhere';
import type { Bookmark } from '../../src/core/sync/records';

const mark = (id: number, book = 'b1'): MarkThere => ({ id, book, file: 'f1', ms: id * 1000, bookMs: id * 1000, at: 1_790_000_000_000 });

function setUp(marks: MarkThere[]) {
  const lists: Record<string, Bookmark[]> = {};
  let onNew = (): void => {};
  const there = {
    marks,
    dropped: [] as number[],
    save: vi.fn(async (bookId: string, list: Bookmark[]) => void (lists[bookId] = list)),
    onAdded: vi.fn(),
  };
  const stop = takeMarks({
    elsewhere: {
      take: async () => ({ marks: [...there.marks], upTo: there.marks.at(-1)?.id ?? 0 }),
      drop: async (upTo) => {
        there.dropped.push(upTo);
        there.marks = there.marks.filter((m) => m.id > upTo);
      },
      onNew: (cb) => ((onNew = cb), () => (onNew = () => {})),
    },
    load: async (bookId) => lists[bookId] ?? [],
    save: there.save,
    onAdded: there.onAdded,
  });
  const settle = () => new Promise((r) => setTimeout(r, 5));
  return { lists, there, stop, settle, isNew: () => onNew() };
}

describe('bookmarks from a watch', () => {
  it('are taken at the start and with each new one, each into its book', async () => {
    const { lists, there, settle, isNew } = setUp([mark(1), mark(2, 'b2')]);
    await settle();
    expect(lists.b1).toEqual([{ id: 'bm-there-1', bookPositionMs: 1000, partFileId: 'f1', partOffsetMs: 1000, createdAt: new Date(1_790_000_000_000).toISOString() }]);
    expect(lists.b2).toHaveLength(1);
    expect(there.dropped).toEqual([2]);
    there.marks = [mark(3)];
    isNew();
    await settle();
    expect(lists.b1!.map((b) => b.id)).toEqual(['bm-there-1', 'bm-there-3']);
    expect(there.onAdded).toHaveBeenCalledTimes(2);
  });

  it('stay there when they can’t be stored, and are not put in twice', async () => {
    const { lists, there, settle, isNew } = setUp([]);
    await settle();
    expect(there.onAdded).not.toHaveBeenCalled();
    there.marks = [mark(1), mark(2, 'b2')];
    there.save.mockImplementationOnce(async (bookId, list) => void (lists[bookId] = list)).mockRejectedValueOnce(new Error('full'));
    isNew();
    await settle();
    expect(there.dropped).toEqual([]);
    isNew();
    await settle();
    expect(lists.b1).toHaveLength(1);
    expect(lists.b2).toHaveLength(1);
    expect(there.marks).toEqual([]);
  });
});
