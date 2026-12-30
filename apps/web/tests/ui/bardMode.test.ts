// @vitest-environment jsdom
/** Bard mode: its plays hold together, a book finds its world, and its small player does what the plain one does. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { get } from 'svelte/store';
import DeskBard from '../../src/ui/bard/DeskBard.svelte';
import Theatre from '../../src/ui/bard/Theatre.svelte';
import { actFor, listenersAt, propsIn, storyProps } from '../../src/ui/bard/acts';
import { bardMode, bardOn } from '../../src/ui/bard/mode';
import { playFor, PLAYS } from '../../src/ui/bard/plays';
import { placeOf, worldAt, worldOf, WORLDS } from '../../src/ui/bard/worlds';
import { setEInk } from '../../src/ui/stores/eInk';

beforeEach(() => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} })));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(PLAYS.map((p) => [p.id, p] as const))('the play %s only calls who is in it, and everybody speaks before it ends', (_, play) => {
  for (const beat of play.beats) {
    if (beat.who) expect(play.cast, beat.who).toHaveProperty(beat.who);
    expect(beat.at).toBeLessThan(play.ends);
  }
  expect(play.beats.map((b) => b.at)).toEqual(play.beats.map((b) => b.at).sort((a, b) => a - b));
  render(Theatre, { play, world: worldAt(placeOf(play.world)), still: true });
  expect(screen.getByText(play.title)).toBeTruthy();
});

it('each world has a play, and the street never ends', () => {
  for (const { id } of WORLDS) expect(PLAYS.some((p) => p.world === id), id).toBe(true);
  for (let n = 0; n < 30; n++) expect(playFor('noir', n)).toBeTruthy();
  expect(worldAt(-1).id).toBe(WORLDS.at(-1)!.id);
  expect(worldAt(WORLDS.length * 3).id).toBe(WORLDS[0]!.id);
});

it('a book is in the world of its genres, else of its title, else always in the same one', () => {
  const of = (over: object) => worldOf({ id: 'x', title: 'Untold', genres: [], moods: [], ...over });
  expect(of({ genres: ['Science Fiction'] })).toBe('future');
  expect(of({ genres: ['Horror'] })).toBe('haunted');
  expect(of({ genres: ['Fantasy'] })).toBe('fantasy');
  expect(of({})).toBe(of({}));
});

it('the bard acts what a line says', () => {
  expect(actFor('Who goes there?')).toBe('point');
  expect(actFor('Run!')).toBe('grand');
  expect(actFor('She told him in a whisper.')).toBe('whisper');
  expect(actFor('')).toBeNull();
  expect(propsIn('The dragon slept.')).toEqual(['dragon']);
  expect(propsIn('A vacation.')).toEqual([]);
  expect(storyProps('The Lost Key', 'sea')[0]).toBe('key');
  expect(listenersAt(0, 8)).toBeLessThan(listenersAt(600_000, 8));
});

it('is off until it is asked for, and always off on an e-ink screen', () => {
  expect(get(bardMode)).toBe(false);
  bardMode.set(true);
  setEInk(false);
  expect(get(bardOn)).toBe(true);
  setEInk(true);
  expect(get(bardOn)).toBe(false);
  setEInk(false);
  bardMode.set(false);
});

const NOW = { bookId: 'b', title: 'Emma', chapter: 'Two', cover: null, startMs: 100_000, endMs: 300_000, bookMs: 130_000, playing: true, locked: false, skipBackMs: 10_000, skipForwardMs: 30_000, sleep: null, sleepRemainingMs: null, lines: null, bard: 'noir' };
const hands = () => ({ ask: vi.fn(), onWindow: vi.fn(), onOpen: vi.fn() });

it('the small bard works the book', async () => {
  const h = hands();
  render(DeskBard, { now: NOW, ...h });
  await fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Skip back 10 seconds' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Skip forward 30 seconds' }));
  expect(h.ask.mock.calls).toEqual([[{ do: 'toggle' }], [{ do: 'back' }], [{ do: 'forward' }]]);
  const line = screen.getByRole<HTMLInputElement>('slider', { name: 'Place in the chapter' });
  expect(line.value).toBe('30000');
  await fireEvent.input(line, { target: { value: '50000' } });
  await fireEvent.change(line, { target: { value: '50000' } });
  expect(h.ask).toHaveBeenLastCalledWith({ do: 'seek', bookId: 'b', bookMs: 150_000 });
  await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
  await fireEvent.click(screen.getByRole('button', { name: '30 min' }));
  expect(h.ask).toHaveBeenLastCalledWith({ do: 'sleep', timer: { kind: 'minutes', minutes: 30 } });
  await fireEvent.click(screen.getByRole('button', { name: 'Open Bard' }));
  expect(h.onOpen).toHaveBeenCalledOnce();
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(h.onWindow).toHaveBeenCalledExactlyOnceWith('close');
});

it('the small bard says the line that is read, and nothing moves the book while a question is open', () => {
  render(DeskBard, { now: { ...NOW, locked: true, lines: { index: 3, before: '', now: 'It was a dark night.', after: 'Not yet.', part: 0 } }, ...hands() });
  expect(screen.getByText('It was a dark night.')).toBeTruthy();
  expect(screen.queryByText('Not yet.')).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Pause' }).disabled).toBe(true);
});

it('with no book open the small bard says so', () => {
  render(DeskBard, { now: null, ...hands() });
  expect(screen.getByText('No book is open.')).toBeTruthy();
});
