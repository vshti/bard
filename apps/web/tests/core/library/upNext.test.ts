import { describe, expect, it } from 'vitest';
import { addUpNext, dropUpNext, inOrder, mergeUpNext, moveUpNext, NOTHING_NEXT, parseUpNext, type UpNext } from '../../../src/core/library/upNext';

const at = (n: number): Date => new Date(1_800_000_000_000 + n * 1000);
const list = (...ids: string[]): UpNext => addUpNext(NOTHING_NEXT, ids, at(0));

describe('up next', () => {
  it('adds at the end in the order given, and takes off', () => {
    const u = addUpNext(list('c', 'a'), ['b'], at(1));
    expect(inOrder(u)).toEqual(['c', 'a', 'b']);
    expect(inOrder(dropUpNext(u, ['a', 'never'], at(2)))).toEqual(['c', 'b']);
    expect(inOrder(addUpNext(dropUpNext(u, ['c'], at(2)), ['c'], at(3)))).toEqual(['a', 'b', 'c']);
  });

  it('moves to any place, by a change of that book alone', () => {
    const u = list('a', 'b', 'c', 'd');
    for (const [id, to, wanted] of [['d', 0, 'dabc'], ['a', 3, 'bcda'], ['a', 1, 'bacd'], ['c', 1, 'acbd'], ['b', 99, 'acdb']] as const) {
      const moved = moveUpNext(u, inOrder(u), id, to, at(1));
      expect(inOrder(moved).join('')).toBe(wanted);
      expect(Object.keys(moved.books).filter((x) => moved.books[x] !== u.books[x])).toEqual([id]);
    }
    expect(moveUpNext(u, inOrder(u), 'b', 1, at(1))).toBe(u);
    expect(moveUpNext(u, inOrder(u), 'x', 1, at(1))).toBe(u);
  });

  it('goes on when no number is left between two', () => {
    let u = list('a', 'b', 'c');
    for (let i = 1; i < 300; i++) {
      const order = inOrder(u);
      u = moveUpNext(u, order, order[2]!, 1, at(i));
      expect(inOrder(u)).toEqual([order[0], order[2], order[1]]);
    }
  });

  it('two devices that change it at once keep both changes, and agree', () => {
    const u = list('a', 'b', 'c');
    const one = moveUpNext(u, inOrder(u), 'c', 0, at(1));
    const other = addUpNext(dropUpNext(u, ['a'], at(2)), ['d'], at(3));
    const both = mergeUpNext(one, other);
    expect(inOrder(both)).toEqual(['c', 'b', 'd']);
    expect(mergeUpNext(other, one)).toEqual(both);
    // At the same moment too.
    const x = addUpNext(NOTHING_NEXT, ['x'], at(1));
    const y = addUpNext(NOTHING_NEXT, ['w', 'x'], at(1));
    expect(mergeUpNext(x, y)).toEqual(mergeUpNext(y, x));
  });

  it('a slow clock loses nothing, and what is malformed is dropped', () => {
    expect(inOrder(dropUpNext(list('a'), ['a'], at(-500)))).toEqual([]);
    expect(mergeUpNext(list('a'), dropUpNext(list('a'), ['a'], at(-500))).books.a!.rank).toBeNull();
    expect(parseUpNext('{')).toBeNull();
    expect(parseUpNext('{"schemaVersion":2}')).toBe('newer');
    const when = at(0).toISOString();
    const text = JSON.stringify({ schemaVersion: 1, books: { a: { at: when, rank: 1 }, b: { at: 'x', rank: 1 }, c: { at: when }, d: null, e: { at: when, rank: null } } });
    expect(Object.keys((parseUpNext(text) as UpNext).books)).toEqual(['a', 'e']);
    expect(parseUpNext(JSON.stringify(list('a', 'b')))).toEqual(list('a', 'b'));
  });
});
