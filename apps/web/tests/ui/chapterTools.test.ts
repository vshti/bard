/** Plan 1.6 Task 5: renaming many chapters at once. Behaviour from docs/mockups/edit-book.html. */
import { describe, expect, it } from 'vitest';
import { linkTwins, numberFrom, replaceInAll, selectRange, shiftNumbers, typeInAll } from '../../src/ui/chapterTools';

const set = (...n: number[]) => new Set(n);
const all = (names: string[]) => new Set(names.keys());

describe('selectRange', () => {
  it('adds both ends and what is between them, either way round', () => {
    expect(selectRange(set(), 2, 4)).toEqual(set(2, 3, 4));
    expect(selectRange(set(0, 3), 4, 2)).toEqual(set(0, 3, 2, 4));
    expect(selectRange(set(), 1, 1)).toEqual(set(1));
  });

  it('leaves the set it was given alone', () => {
    const before = set(9);
    selectRange(before, 0, 1);
    expect(before).toEqual(set(9));
  });
});

describe('shiftNumbers', () => {
  it.each([
    ['Part 2', 1, 'Part 3'],
    ['09', 1, '10'],
    ['01', 1, '02'],
    ['099', 1, '100'],
    ['10', -1, '9'],
    ['010', -1, '009'],
    ['1', -1, '0'],
    ['Part 2: 1984', 1, 'Part 3: 1984'],
    ['Disc 2 - 07', 1, 'Disc 3 - 07'],
    ['99999999999999999999', 1, '100000000000000000000'],
  ])('%s by %i is %s', (from, by, to) => {
    expect(shiftNumbers([from], set(0), by)).toEqual({ names: [to], changed: 1, skipped: 0 });
  });

  it('skips names without a number, and leaves unselected ones', () => {
    const names = ['Prologue', 'Part 1', 'Part 2', 'Part 3'];
    expect(shiftNumbers(names, set(0, 1, 3), 1)).toEqual({ names: ['Prologue', 'Part 2', 'Part 2', 'Part 4'], changed: 2, skipped: 1 });
    expect(names).toEqual(['Prologue', 'Part 1', 'Part 2', 'Part 3']);
  });

  it('changes nothing when one number would go below 0', () => {
    const names = ['Part 3', 'Part 0', 'Part 2'];
    expect(shiftNumbers(names, all(names), -1)).toEqual({ error: 'below-zero' });
    expect(names).toEqual(['Part 3', 'Part 0', 'Part 2']);
    expect(shiftNumbers(names, set(0, 2), -1)).toMatchObject({ changed: 2 });
  });
});

describe('numberFrom', () => {
  it('counts on over names without a number', () => {
    expect(numberFrom(['Part 1', 'Prologue', 'Part 9'], set(0, 1, 2), 5)).toEqual({
      names: ['Part 5', 'Prologue', 'Part 6'],
      changed: 2,
      skipped: 1,
    });
  });

  it('goes by place in the list, not by the order of ticking, and keeps leading zeros', () => {
    expect(numberFrom(['01', '01', '07', '01'], set(3, 0, 1), 9)).toEqual({ names: ['09', '10', '07', '11'], changed: 3, skipped: 0 });
  });

  it('0 is a number to start from; less is not', () => {
    expect(numberFrom(['Part 4'], set(0), 0)).toMatchObject({ names: ['Part 0'] });
    expect(numberFrom(['Part 4'], set(0), -1)).toEqual({ error: 'below-zero' });
  });
});

describe('typeInAll', () => {
  const parts = ['Part 1', 'Part 2', 'Part 3'];
  const done = (names: string[], changed = names.length, skipped = 0) => ({ names, changed, skipped });

  it('from start: Part becomes Chapter', () => {
    expect(typeInAll(parts, all(parts), 1, 'Chapter 2', 7, 'start')).toEqual(done(['Chapter 1', 'Chapter 2', 'Chapter 3']));
    expect(parts).toEqual(['Part 1', 'Part 2', 'Part 3']);
  });

  it('from start: letter by letter', () => {
    let names = parts;
    for (const [next, caret] of [['art 1', 0], ['rt 1', 0], ['t 1', 0], [' 1', 0], ['C 1', 1], ['Ch 1', 2]] as const) {
      const r = typeInAll(names, all(names), 0, next, caret, 'start');
      if ('error' in r) throw new Error(r.error);
      names = r.names;
    }
    expect(names).toEqual(['Ch 1', 'Ch 2', 'Ch 3']);
  });

  it('from end: the same ending goes, however long the number is', () => {
    const names = ['Part 9 - rbw', 'Part 10 - rbw', 'Part 11 - rbw'];
    expect(typeInAll(names, all(names), 0, 'Part 9', 6, 'end')).toEqual(done(['Part 9', 'Part 10', 'Part 11']));
    let one = names;
    for (let n = 1; n <= 6; n++) {
      const next = 'Part 9 - rbw'.slice(0, 12 - n);
      const r = typeInAll(one, all(one), 0, next, next.length, 'end');
      if ('error' in r) throw new Error(r.error);
      one = r.names;
    }
    expect(one).toEqual(['Part 9', 'Part 10', 'Part 11']);
  });

  it('from end: typing at the end', () => {
    const names = ['Part 9', 'Part 10'];
    expect(typeInAll(names, all(names), 0, 'Part 9!', 7, 'end')).toEqual(done(['Part 9!', 'Part 10!']));
    expect(typeInAll(names, all(names), 0, 'Part 9!', 7, 'start')).toEqual(done(['Part 9!', 'Part 1!0']));
  });

  it('Backspace after a letter and Delete before it are the same, also among equal letters', () => {
    // The first and the second a: the text left is the same, only the cursor tells.
    expect(typeInAll(['aab', 'xyz'], set(0, 1), 0, 'ab', 0, 'start')).toEqual(done(['ab', 'yz']));
    expect(typeInAll(['aab', 'xyz'], set(0, 1), 0, 'ab', 1, 'start')).toEqual(done(['ab', 'xz']));
  });

  it('typing a letter that is there already goes in at the cursor', () => {
    expect(typeInAll(['ab', 'xy'], set(0, 1), 0, 'aab', 1, 'start')).toEqual(done(['aab', 'axy']));
    expect(typeInAll(['ab', 'xy'], set(0, 1), 0, 'aab', 2, 'start')).toEqual(done(['aab', 'xay']));
  });

  it('pasting, also over a selection', () => {
    expect(typeInAll(parts, all(parts), 2, 'My Part 3', 3, 'start')).toEqual(done(['My Part 1', 'My Part 2', 'My Part 3']));
    expect(typeInAll(parts, all(parts), 0, 'Number one 1', 10, 'start')).toEqual(done(['Number one 1', 'Number one 2', 'Number one 3']));
  });

  it('a name too short is left alone and counted', () => {
    const names = ['Part 10', 'End', 'Part 12'];
    expect(typeInAll(names, all(names), 0, 'Part 1', 6, 'start')).toEqual(done(['Part 1', 'End', 'Part 1'], 2, 1));
    expect(typeInAll(['abcd', 'x'], set(0, 1), 0, 'bcd', 0, 'end')).toEqual(done(['bcd', 'x'], 1, 1));
  });

  it('only selected names take part; an edit in another one is its own', () => {
    expect(typeInAll(parts, set(0, 1), 0, 'art 1', 0, 'start')).toEqual(done(['art 1', 'art 2', 'Part 3'], 2));
    expect(typeInAll(parts, set(0, 1), 2, 'art 3', 0, 'start')).toEqual(done(['Part 1', 'Part 2', 'art 3'], 1));
  });

  it('autocorrect away from the cursor: the same change at the same place', () => {
    const names = ['teh end 1', 'teh end 2'];
    expect(typeInAll(names, all(names), 0, 'the end 1', 9, 'start')).toEqual(done(['the end 1', 'the end 2']));
    // The word is put right and a space typed, in one go.
    expect(typeInAll(['teh', 'teh', 'x'], set(0, 1, 2), 0, 'the ', 4, 'start')).toEqual(done(['the ', 'the ', 'x'], 2, 1));
    // The cursor stands before the change.
    expect(typeInAll(names, all(names), 0, 'the end 1', 0, 'start')).toEqual(done(['the end 1', 'the end 2']));
    // Nonsense from the browser must not make nonsense of the names.
    for (const caret of [-1, 99, NaN]) {
      expect(typeInAll(names, all(names), 0, 'the end 1', caret, 'start')).toEqual(done(['the end 1', 'the end 2']));
    }
  });

  it('no change is no change', () => {
    expect(typeInAll(parts, all(parts), 0, 'Part 1', 3, 'start')).toEqual(done(parts, 0));
  });

  describe('whole characters', () => {
    const E = 'e\u0301'; // e and its accent as two code points

    it('never cuts one in half in another name: that name is skipped', () => {
      expect(typeInAll(['ab1', '😀b2'], set(0, 1), 0, 'a1', 1, 'start')).toEqual(done(['a1', '😀b2'], 1, 1));
      expect(typeInAll(['ab1', `${E}b2`], set(0, 1), 0, 'aXb1', 2, 'start')).toEqual(done(['aXb1', `${E}b2`], 1, 1));
      expect(typeInAll(['ab', '👩‍🚀'], set(0, 1), 0, 'aXb', 2, 'end')).toEqual(done(['aXb', '👩‍🚀'], 1, 1));
      expect(typeInAll(['ab', '👍🏽'], set(0, 1), 0, 'a', 1, 'start')).toEqual(done(['a', '👍🏽'], 1, 1));
    });

    it('replaces one as a whole, though both have a half in common', () => {
      // Same first half, then same second half.
      for (const [a, b] of [['😀', '😁'], ['😀', '🨀']] as const) {
        expect(typeInAll([`${a} 1`, `${a} 2`, 'xy 3'], set(0, 1, 2), 0, `${b} 1`, 2, 'start')).toEqual(done([`${b} 1`, `${b} 2`, `${b} 3`]));
        expect(typeInAll([`${a} 1`, `${a} 2`], set(0, 1), 0, `${b} 1`, 4, 'start')).toEqual(done([`${b} 1`, `${b} 2`]));
      }
    });

    it('an accent put on or taken off changes the letter with it', () => {
      expect(typeInAll(['e1', 'e2'], set(0, 1), 0, `${E}1`, 2, 'start')).toEqual(done([`${E}1`, `${E}2`]));
      expect(typeInAll([`${E}1`, `${E}2`], set(0, 1), 0, 'e1', 1, 'start')).toEqual(done(['e1', 'e2']));
    });
  });
});

describe('replaceInAll: the browser said what was selected', () => {
  it('replaces the same places everywhere, though the new text starts like the old one', () => {
    // From the texts alone this looks like deleting "art" after a P.
    const names = ['Part 1', 'Book 2'];
    expect(replaceInAll(names, set(0, 1), 0, 'P 1', { start: 0, end: 4, caret: 1 }, 'start')).toEqual({ names: ['P 1', 'P 2'], changed: 2, skipped: 0 });
    expect(typeInAll(names, set(0, 1), 0, 'P 1', 1, 'start')).toMatchObject({ names: ['P 1', 'B 2'] });
  });

  it('falls back to the cursor when the text outside the selection changed too', () => {
    const names = ['teh end', 'teh end'];
    expect(replaceInAll(names, set(0, 1), 0, 'the END', { start: 4, end: 7, caret: 7 }, 'start')).toMatchObject({ names: ['the END', 'the END'] });
  });

  it('is typeInAll when nothing was selected', () => {
    expect(replaceInAll(['ab', 'xy'], set(0, 1), 0, 'aab', { start: 0, end: 0, caret: 1 }, 'start')).toMatchObject({ names: ['aab', 'axy'] });
  });
});

describe('linkTwins: chapters at one time in one file share their name', () => {
  const keys = ['f@0', 'f@9', 'f@9', 'g@9'];
  const originals = ['A', 'B', 'C', 'D'];

  it('what one gets, the other gets', () => {
    expect(linkTwins(keys, originals, ['A', 'B', 'C', 'D'], ['A', 'B', 'C2', 'D'])).toEqual(['A', 'C2', 'C2', 'D']);
  });

  it('the one being typed in counts, else the first new name', () => {
    const now = ['A', 'B1', 'C1', 'D'];
    expect(linkTwins(keys, originals, originals, now)).toEqual(['A', 'B1', 'B1', 'D']);
    expect(linkTwins(keys, originals, originals, now, 2)).toEqual(['A', 'C1', 'C1', 'D']);
  });

  it('back to the original is that for both, each to its own; a new name counts more', () => {
    expect(linkTwins(keys, originals, ['A', 'X', 'X', 'D'], ['A', 'B', 'X', 'D'])).toEqual(originals);
    expect(linkTwins(keys, originals, ['A', 'X', 'X', 'D'], ['A', 'B', 'Y', 'D'])).toEqual(['A', 'Y', 'Y', 'D']);
  });

  it('nothing changed, or no twins: the very same list', () => {
    expect(linkTwins(keys, originals, originals, originals)).toBe(originals);
    const next = ['x', 'y'];
    expect(linkTwins(['f@0', 'f@1'], ['a', 'b'], ['a', 'b'], next)).toBe(next);
  });
});
