/** Plan 8: what is taken from a book for a question. All of the texts are made up. */
import { describe, expect, it } from 'vitest';
import { scenesFor } from '../../../src/core/explain/scenes';
import { sentenceIn, stretchesOf, unmet, Words } from '../../../src/core/explain/text';

const said = (text: string, word: string): string => {
  const { from, to } = sentenceIn(text, text.indexOf(word), 'en');
  return text.slice(from, to);
};

describe('the sentence', () => {
  const text = 'A title\nMarit rowed out. The bell rang twice! Nobody came.\n“Where is he?” she asked.';
  it.each([
    ['rowed', 'Marit rowed out.'],
    ['bell', 'The bell rang twice!'],
    ['came', 'Nobody came.'],
    ['title', 'A title'],
    ['Where', '“Where is he?” she asked.'],
  ])('of “%s”', (word, sentence) => expect(said(text, word)).toBe(sentence));

  it.each([
    ['She said that Mr. Lund had never paid Dr. Holm for it. He left.', 'said', 'She said that Mr. Lund had never paid Dr. Holm for it.'],
    ['She said that Mr. Lund had never paid Dr. Holm for it. He left.', 'Holm', 'She said that Mr. Lund had never paid Dr. Holm for it.'],
    ['It rained. J. R. Lund came in.', 'came', 'J. R. Lund came in.'],
    ['“Why now?” Marit asked. Nobody knew.', 'asked', '“Why now?” Marit asked.'],
    ['“Why now?” Marit asked. Nobody knew.', 'now', '“Why now?” Marit asked.'],
    ['“Why now?” “Because.”', 'Because', '“Because.”'],
  ])('%s: “%s”', (all, word, sentence) => expect(said(all, word)).toBe(sentence));

  it('at the very start and the very end', () => {
    expect(sentenceIn('One.', 0, 'en')).toEqual({ from: 0, to: 4 });
    expect(sentenceIn('One. Two.', 8, 'nonsense!')).toEqual({ from: 5, to: 9 });
  });
});

describe('the pieces that get a note', () => {
  const chapters = (...lengths: number[]): { text: string; starts: number[] } => {
    const starts: number[] = [];
    let text = '';
    for (const length of lengths) {
      starts.push(text.length);
      text += `${'word '.repeat(19)}line\n`.repeat(Math.ceil(length / 100));
    }
    return { text, starts };
  };

  it('are chapters; the one that is being read is none yet', () => {
    const { text, starts } = chapters(5000, 7000, 3000);
    expect(stretchesOf(text, starts)).toEqual([{ from: 0, to: 5000 }, { from: 5000, to: 12_000 }]);
    expect(stretchesOf(text, starts, true)).toHaveLength(3);
  });
  it('a title page goes along with what follows', () => {
    const { text, starts } = chapters(200, 300, 5000, 100);
    expect(stretchesOf(text, starts)).toEqual([{ from: 0, to: 5500 }]);
  });
  it('a book in one file is cut at paragraphs, and the same however far one has read', () => {
    const { text, starts } = chapters(200_000);
    const all = stretchesOf(text, starts);
    expect(all.length).toBeGreaterThan(2);
    for (const { from, to } of all) {
      expect(to - from).toBeLessThanOrEqual(60_000);
      expect(text[to - 1]).toBe('\n');
    }
    for (const end of [70_000, 100_050, 150_000]) {
      const some = stretchesOf(text.slice(0, end), [0]);
      expect(all.slice(0, some.length)).toEqual(some);
      expect(some.at(-1)!.to).toBeLessThanOrEqual(end);
    }
  });
});

describe('names', () => {
  const words = new Words('Then Marit saw Lik-Østra’s boat. Bell metal, said the bell maker. I know Marit, and I’m glad.');
  it('are words with a capital within a sentence, and never without one', () => {
    expect(['marit', 'lik-østra'].map((w) => words.isName(w))).toEqual([true, true]);
    expect(['then', 'bell', 'i', "i'm", 'boat', 'nobody'].some((w) => words.isName(w))).toBe(false);
  });
  it('the ones that were not met', () => {
    expect(unmet("Marit's friend is Oskar. Perhaps Marit knows Lik-Østra.", words)).toEqual(['oskar', 'perhaps']);
  });
});

describe('earlier scenes', () => {
  const filler = (n: number): string => Array.from({ length: n }, (_, i) => `They walked on along the shore for a while and spoke of the weather, number ${i}.`).join('\n');
  const text = [filler(60), 'A tall man named Oskar Lund sold them a red lantern.', filler(60), 'In the evening Oskar broke the lantern and wept.', filler(60)].join('\n');
  const find = (asked: string, near = '', budget = 6000): string =>
    scenesFor({ text, until: text.length, words: new Words(text), asked, near, budget }).map(({ from, to }) => text.slice(from, to)).join('|');

  it('have what the question names, in the order of the story', () => {
    const found = find('Why did Oskar say that?');
    expect(found).toContain('named Oskar Lund');
    expect(found).toContain('Oskar broke');
    expect(found.indexOf('Lund')).toBeLessThan(found.indexOf('broke'));
    expect(found.length).toBeLessThan(6000);
  });
  it('go by the lines before when the sentence says only “he”', () => expect(find('He was gone.', 'So Oskar went out.')).toContain('Oskar broke'));
  it('are never more than fit, and none when nothing is found', () => {
    expect(find('Oskar', '', 100)).toBe('');
    expect(find('zebra')).toBe('');
    expect(scenesFor({ text: '', until: 0, words: new Words(''), asked: 'Oskar', near: '', budget: 100 })).toEqual([]);
  });
});

it('a German noun is no name, and a person is', () => {
  const words = new Words('Dann kam der Verrat, und mit ihm Torvald, durch die Tür.', 'de-DE');
  expect([words.isName('verrat'), words.isName('torvald')]).toEqual([false, true]);
});
