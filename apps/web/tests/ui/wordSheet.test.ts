// @vitest-environment jsdom
/** Plan 4.4: what the sheet of a held word says. */
import { fireEvent, render, screen } from '@testing-library/svelte';
import { readable } from 'svelte/store';
import { tick } from 'svelte';
import { expect, it, vi } from 'vitest';
import type { Dictionary, Lookup } from '../../src/app/dictionary';
import type { Article, Entry } from '../../src/core/dictionary/wikimedia';
import WordSheet from '../../src/ui/reader/WordSheet.svelte';

const entry = (word: string, text: string, source = 'Wiktionary'): Entry => ({ word, language: 'English', source, url: 'https://en.wiktionary.org/wiki/x', meanings: [{ kind: 'Noun', texts: [{ text }], more: 2 }] });
const harbor: Article = { title: 'Harbor', about: 'Sheltered water', text: 'A harbor is a place for ships.', picture: 'https://upload.wikimedia.org/a.jpg', page: 'https://en.wikipedia.org/wiki/Harbor' };
const never = new Promise<never>(() => {});
function sheet(answers: Partial<Lookup> | ((word: string) => Partial<Lookup>), props: Record<string, unknown> = {}) {
  const lookUp = vi.fn((word: string): Lookup => ({ own: Promise.resolve([]), online: Promise.resolve([]), article: Promise.resolve(null), ...(typeof answers === 'function' ? answers(word) : answers) }));
  const dictionary = { isOnline: readable(true), lookUp } as unknown as Dictionary;
  const all = { open: true, word: 'harbour', language: 'en', asked: {}, dictionary, onPicture: vi.fn(), onClose: vi.fn(), ...props };
  return { ...render(WordSheet, all), lookUp, all };
}
const settle = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r));
  await tick();
};
const status = (): string => screen.getByRole('status').textContent!;

it('looks it up, then shows meanings, picture and where they are from', async () => {
  const { all } = sheet({ online: Promise.resolve([entry('harbour', 'a place for ships')]), article: Promise.resolve(harbor) });
  expect(status()).toBe('Looking it up…');
  await settle();
  expect(status()).toBe('Found.');
  screen.getByText('a place for ships');
  screen.getByText('2 more at Wiktionary');
  expect(screen.getByRole('link', { name: 'Wiktionary' })).toHaveProperty('rel', 'noopener noreferrer');
  screen.getByText('Sheltered water');
  await fireEvent.click(screen.getByRole('button', { name: 'Picture: Harbor' }));
  expect(all.onPicture).toHaveBeenCalledWith('https://upload.wikimedia.org/a.jpg', 'Harbor');
  await fireEvent.error(document.querySelector('.word-picture img')!);
  expect(document.querySelector('.word-picture')).toBeNull();
  screen.getByText('A harbor is a place for ships.'); // its text stays
});

const silent = Promise.reject(new Error('no answer'));
silent.catch(() => {});
it.each<[string, Partial<Lookup>, string]>([
  ['no such word', {}, 'Wiktionary doesn\'t know “harbour”.'],
  ['no answer', { online: silent }, "Wiktionary didn't answer."],
  ['turned off, no own dictionary', { online: Promise.resolve(null) }, 'Looking words up online is off. You can turn it on in Settings.'],
  ['turned off, and it is in one', { online: Promise.resolve(null), own: Promise.resolve([entry('harbour', 'safe', 'Mine')]) }, ''],
])('%s', async (_, answers, says) => {
  sheet(answers);
  await settle();
  expect(status()).toBe(says);
});

it('asks once more when it is told to', async () => {
  let tries = 0;
  const { lookUp } = sheet(() => ({ online: tries++ ? Promise.resolve([entry('harbour', 'a place')]) : Promise.reject(new Error('x')) }));
  await settle();
  await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await settle();
  screen.getByText('a place');
  expect(lookUp).toHaveBeenCalledTimes(2);
});

it('the same word, held again, is asked anew', async () => {
  let entries = [entry('harbour', 'a place')];
  const { rerender, all } = sheet(() => ({ online: Promise.resolve(entries) }));
  await settle();
  entries = [entry('harbour', 'another')];
  await rerender({ ...all, open: false });
  await rerender({ ...all, open: true, asked: {} });
  await settle();
  screen.getByText('another');
});

it('its picture is asked for without a word about this site or the reader', async () => {
  sheet({ online: Promise.resolve([entry('harbour', 'x')]), article: Promise.resolve(harbor) });
  await settle();
  const img = document.querySelector('.word-picture img')!;
  expect([img.getAttribute('crossorigin'), img.getAttribute('referrerpolicy')]).toEqual(['anonymous', 'no-referrer']);
});

it('a second word never gets the first one’s answer', async () => {
  let late: (e: Entry[]) => void = () => {};
  const { rerender, all } = sheet((word) => ({ online: word === 'harbour' ? new Promise((r) => (late = r)) : never }));
  await rerender({ ...all, word: 'bell' });
  late([entry('harbour', 'a place for ships')]);
  await settle();
  expect(status()).toBe('Looking it up…');
  expect(screen.queryByText('a place for ships')).toBeNull();
});

it('Google: a page of its own, or a panel where there is one', async () => {
  const { unmount } = sheet({});
  expect(screen.getByRole('link', { name: 'Search Google' })).toHaveProperty('href', 'https://www.google.com/search?q=harbour');
  unmount();
  const onSearch = vi.fn();
  sheet({}, { onSearch });
  await fireEvent.click(screen.getByRole('button', { name: 'Search Google' }));
  expect(onSearch).toHaveBeenCalledOnce();
});

it('a name that Wiktionary does not know can have an article', async () => {
  sheet({ article: Promise.resolve(harbor) });
  await settle();
  expect(status()).toContain("doesn't know");
  screen.getByText('A harbor is a place for ships.');
});
