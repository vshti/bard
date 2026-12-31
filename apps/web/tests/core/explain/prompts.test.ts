import { expect, it } from 'vitest';
import { fitNotes, notesFor, questionFor } from '../../../src/core/explain/prompts';
import type { Turn } from '../../../src/core/explain/records';

const material = { notes: [], scenes: [], before: 'It was late. ', sentence: 'He left.' };
const note = (n: number, full = 100, brief = 10) => ({ where: `C${n}`, note: { full: 'f'.repeat(full), brief: 'b'.repeat(brief) } });

it('notes that fit go whole; else the older ones in a sentence, and the oldest not at all', () => {
  const all = [note(1), note(2), note(3)];
  expect(fitNotes(all).map((n) => n.text.length)).toEqual([100, 100, 100]);
  expect(fitNotes(all, 200).map((n) => [n.where, n.text.length])).toEqual([['C1', 10], ['C2', 10], ['C3', 100]]);
  expect(fitNotes(all, 40).map((n) => n.where)).toEqual(['C2', 'C3']);
  expect(fitNotes([note(1, 0, 0)])).toEqual([]);
});

it('of earlier answers the first stays, then as many of the latest as fit', () => {
  const turn = (question: string | null, text: string): Turn => ({ question, answer: { text }, at: text });
  const turns = [turn(null, 'the first'), turn('Old?', 'o'.repeat(5000)), turn('Newer?', 'n'.repeat(5000)), turn('Newest?', 'yes')];
  const { said } = questionFor(material, turns, 'And now?');
  expect(said.map((s) => s.role)).toEqual(['user', 'model', 'user', 'model', 'user', 'model', 'user']);
  const all = said.map((s) => s.text).join('\n');
  for (const kept of ['It was late. ⟦He left.⟧', 'the first', 'Newer?', 'Newest?', 'Their question: And now?']) expect(all).toContain(kept);
  expect(all).not.toContain('Old?');
});

it('an answer without a text is none, and empty parts are left out', () => {
  const { read } = questionFor({ ...material, notes: [{ where: 'One', text: 'n' }] }, [], null);
  expect(read({ how: [] })).toBeNull();
  expect(read('x')).toBeNull();
  expect(read({ text: ' He  went. ', how: [{ where: '[One]', text: 'a' }, { where: 'Two' }, { where: 'Never sent', text: 'b' }], matters: '', open: 3 })).toEqual({ text: 'He went.', how: [{ where: 'One', text: 'a' }, { where: '', text: 'b' }] });
});

it('notes come back by their number, and strange numbers are dropped', () => {
  const { read } = notesFor([{ where: 'One', text: 'a' }, { where: 'Two', text: 'b' }]);
  expect([...read({ notes: [{ part: 2, full: 'B', brief: 'b' }, { part: 3, full: 'C' }, { part: 0 }] })!]).toEqual([[1, { full: 'B', brief: 'b' }]]);
  expect(read({ notes: [] })).toBeNull();
});

it('of a whole book the story is asked, without what a sample of the next one tells', () => {
  const q = questionFor({ notes: [{ where: 'One', text: 'They met.' }], scenes: [], before: 'The end.', sentence: null, isWhole: true }, [], null);
  expect(q.system).toContain('a sample of another book');
  expect(q.said[0]!.text).toMatch(/## Notes on the book\n[^]*## The last pages\n[^]*how it ended/);
});
