/** The chapters of an audiobook, found in what is said in it. */
import { describe, expect, it } from 'vitest';
import { findChapters, numberAt } from '../../../src/core/spoken/headings';
import type { Line, Transcript } from '../../../src/core/spoken/record';

const STORY = (n: number): string[] => Array.from({ length: 30 }, (_, i) => `On night ${n * 100 + i} the keeper of lamp ${n * 7 + i} wrote ${n} letters about harbour ${i} to the magistrate.`);
/** `|`: a pause before what follows. */
function told(files: string[][]): Transcript {
  return {
    schemaVersion: 1,
    bookId: 'b',
    updatedAt: '',
    parts: files.map((says, f) => {
      let at = 400;
      const lines = says.map((text): Line => {
        if (text.startsWith('|')) at += 1_200;
        const words = text.replace(/^\|/, '');
        const begin = at;
        at += words.split(' ').length * 400 + 100;
        return [begin, at - 50, words];
      });
      return { fileId: `f${f}`, size: 1, toMs: at, whole: true, lines };
    }),
  };
}
const titles = (t: Transcript, ebook?: Parameters<typeof findChapters>[1]): string[] => Object.values(findChapters(t, ebook) ?? {}).flat().map(([, title]) => title);

it('reads numbers as they are said or written', () => {
  const n = (text: string): number | undefined => numberAt(text)?.n;
  expect([n('12'), n('One.'), n('twenty-three, and'), n('Twenty one'), n('XIV'), n('one hundred and five'), n('a hundred'), n('Ivory'), n('3.5'), n('two hundred'), n('forty')]).toEqual([12, 1, 23, 21, 14, 105, undefined, undefined, undefined, 200, 40]);
  expect(numberAt('Two and a half')).toEqual({ n: 2, length: 3 });
});

describe('what is said', () => {
  it('finds chapters with their names, and where they begin', () => {
    const t = told([['This is Audible.', ...STORY(0), '|Prologue.', ...STORY(1), '|Chapter One.', '|The boy who waited.', `|${STORY(2)[0]}`, ...STORY(2).slice(1), '|Chapter Two', '|A Shop of Lamps', `|${STORY(3)[0]}`, ...STORY(3), '|Chapter three: Fire!', ...STORY(4)]]);
    expect(titles(t)).toEqual(['Opening', 'Prologue', 'Chapter 1: The boy who waited', 'Chapter 2: A Shop of Lamps', 'Chapter 3: Fire!']);
    const [, [ms]] = findChapters(t)!.f0! as [unknown, [number, string]];
    expect(ms).toBe(t.parts[0]!.lines.find((l) => l[2] === 'Prologue.')![0]);
  });

  it('takes no short first sentence for a name', () => {
    const t = told([['|Chapter 1.', '|Ilse ran.', ...STORY(1), '|Chapter 2.', ...STORY(2), '|Chapter 3.', ...STORY(3), '|Chapter 4. The lamps went out and nobody in the whole harbour knew the reason for it.', ...STORY(4)]]);
    expect(titles(t)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4']);
  });

  it('leaves out what is only spoken about', () => {
    const t = told([['|Chapter one.', ...STORY(1), '|Chapter nine is the one he liked.', '|Chapter 40.', ...STORY(2), 'Chapter two.', '|Chapter two.', ...STORY(3), '|Part of him was glad.', '|Chapter three.', ...STORY(4)]]);
    expect(titles(t)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3']);
  });

  it('counts again in a new part, which is one place with its first chapter', () => {
    const t = told([['|Part One.', '|Chapter One.', ...STORY(1), '|Chapter Two.', ...STORY(2)], ['|Part Two.', '|Chapter One.', ...STORY(3), '|Chapter Two.', ...STORY(4)]]);
    expect(findChapters(t)).toEqual({ f0: [[0, 'Part 1 · Chapter 1'], [expect.any(Number), 'Chapter 2']], f1: [[0, 'Part 2 · Chapter 1'], [expect.any(Number), 'Chapter 2']] });
  });

  it('goes by numbers alone where they count through the book', () => {
    expect(titles(told([['|One.', '|He ran.', ...STORY(1), '|Two.', '|It rained.', ...STORY(2), '|Three.', '|', ...STORY(3), '|4', '|', ...STORY(4)]]))).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4']);
    // Counted aloud.
    expect(findChapters(told([[...STORY(1), '|One.', '|Two.', '|Three.', '|Four.', ...STORY(2)]]))).toBeNull();
  });

  it('finds none where there are none', () => {
    expect(findChapters(told([[...STORY(1), '|Chapter one.', ...STORY(2)]]))).toBeNull();
    expect(findChapters(told([[]]))).toBeNull();
  });
});

describe('with the ebook', () => {
  const names = ['Cover', 'The Lamp', 'Feathers', '3', 'Notes'];
  const bodies = [['A book by nobody in particular.'], STORY(1), STORY(2), STORY(3), ['These notes are only printed in the book, and were read by none.']];
  let text = '';
  const chapters = names.map((title, i) => {
    const at = text.length;
    text += `${title}\n${bodies[i]!.join('\n')}\n`;
    return { title, at };
  });

  it('has its names, where the narrator says only a number or nothing', () => {
    const t = told([['Welcome to this recording of a tale.', ...STORY(0), '|Chapter One.', ...STORY(1), ...STORY(2), '|Chapter Three.', ...STORY(3)]]);
    expect(titles(t, { text, chapters })).toEqual(['Opening', 'The Lamp', 'Feathers', 'Chapter 3']);
    const ms = findChapters(t, { text, chapters })!.f0!.map(([at]) => at);
    expect(ms[1]).toBe(t.parts[0]!.lines.find((l) => l[2] === 'Chapter One.')![0]);
    expect(ms[2]).toBe(t.parts[0]!.lines.find((l) => l[2] === STORY(2)[0])![0]);
  });

  it('goes by what is said when it is the ebook of another book', () => {
    const t = told([['|Chapter One.', ...STORY(6), '|Chapter Two.', ...STORY(7)]]);
    expect(titles(t, { text: 'The train was late again. '.repeat(200), chapters: [{ title: 'A', at: 0 }, { title: 'B', at: 2600 }] })).toEqual(['Chapter 1', 'Chapter 2']);
  });
});
