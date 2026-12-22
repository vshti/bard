// @vitest-environment jsdom
/** Plan 1.5 Task 3: "Moved to 2:20 from iPad", with Undo and ✕. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { positionMove, type PositionMove } from '../../src/ui/stores/app';
import MovedBar from '../../src/ui/components/MovedBar.svelte';

const h = vi.hoisted(() => ({
  services: { undoMove: vi.fn(async () => {}), dismissMove: vi.fn() },
}));

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => ({ services: h.services }) };
});

const MOVE: PositionMove = {
  bookId: 'wok',
  toMs: 140_000,
  deviceName: 'iPad',
  previous: {
    bookPositionMs: 72_000,
    partFileId: 'f-wok',
    partOffsetMs: 72_000,
    deviceId: 'd1',
    deviceName: 'Windows',
    listenedAt: '2026-12-20T10:00:00.000Z',
  },
};

beforeEach(() => {
  h.services.undoMove.mockReset().mockResolvedValue(undefined);
  h.services.dismissMove.mockReset();
  positionMove.set(null);
});
afterEach(() => {
  cleanup();
  positionMove.set(null);
  vi.useRealTimers();
});

it('shows nothing until Bard has moved the position', async () => {
  render(MovedBar);
  expect(document.querySelector('.moved-bar')).toBeNull();
  positionMove.set(MOVE);
  await tick();
  const bar = screen.getByRole('status');
  expect(bar.querySelector('.moved-text')).toHaveTextContent(/^Moved to 2:20 from iPad$/);
  expect(bar.closest('[aria-modal="true"]')).toBeNull();
  positionMove.set(null);
  await tick();
  expect(document.querySelector('.moved-bar')).toBeNull();
});

it.each([
  [{ toMs: 0 }, 'Moved to 0:00 from iPad'],
  [{ toMs: 11_400_000 }, 'Moved to 3:10:00 from iPad'],
  [{ deviceName: '' }, 'Moved to 2:20 from another device'],
  [{ deviceName: '  ' }, 'Moved to 2:20 from another device'],
  [{ deviceName: undefined as unknown as string }, 'Moved to 2:20 from another device'],
])('reads well for %o', (over, text) => {
  positionMove.set({ ...MOVE, ...over });
  render(MovedBar);
  expect(screen.getByRole('status').querySelector('.moved-text')!.textContent).toBe(text);
});

it.each([
  ['gone', 'The file you were in is gone. This is about the same place.'],
  ['unknown', "Bard can't find the file you were in. This is about the same place."],
] as const)('a place whose file is %s says so, with Undo only where there is a place to go back to', async (missing, text) => {
  positionMove.set({ ...MOVE, missing, previous: null });
  render(MovedBar);
  const bar = screen.getByRole('status');
  expect(bar.querySelector('.moved-text')!.textContent).toBe(text);
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(h.services.dismissMove).toHaveBeenCalledOnce();

  positionMove.set({ ...MOVE, missing });
  await tick();
  expect(bar.querySelector('.moved-text')!.textContent).toBe(text);
  expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
});

it('Undo and ✕ call the services', async () => {
  positionMove.set(MOVE);
  render(MovedBar);
  await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(h.services.dismissMove).toHaveBeenCalledTimes(1);
  await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(h.services.undoMove).toHaveBeenCalledTimes(1);
});

it('one Undo per press: a second tap waits for the first to finish', async () => {
  let finish!: () => void;
  h.services.undoMove.mockImplementation(() => new Promise<void>((r) => (finish = r)));
  positionMove.set(MOVE);
  render(MovedBar);
  const undo = screen.getByRole('button', { name: 'Undo' });
  await fireEvent.click(undo);
  await fireEvent.click(undo);
  expect(h.services.undoMove).toHaveBeenCalledTimes(1);
  // It failed and the bar is still here: Undo can be tried again.
  finish();
  await vi.waitFor(async () => {
    await fireEvent.click(undo);
    expect(h.services.undoMove).toHaveBeenCalledTimes(2);
  });
});

it('a double tap never presses what was under the bar', async () => {
  vi.useFakeTimers();
  const under = document.createElement('button');
  const pressed = vi.fn();
  under.addEventListener('click', pressed);
  document.body.append(under);
  h.services.undoMove.mockImplementation(async () => positionMove.set(null));
  positionMove.set(MOVE);
  render(MovedBar);
  await fireEvent.click(screen.getByRole('button', { name: 'Undo' }), { detail: 1, clientX: 100, clientY: 100 });
  expect(document.querySelector('.moved-bar')).toBeNull();
  await fireEvent.click(under, { clientX: 104, clientY: 98 });
  expect(pressed).not.toHaveBeenCalled();
  // Elsewhere, and a moment later, clicks work as always.
  await fireEvent.click(under, { clientX: 300, clientY: 400 });
  expect(pressed).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(500);
  await fireEvent.click(under, { clientX: 104, clientY: 98 });
  expect(pressed).toHaveBeenCalledTimes(2);
  under.remove();
});

it('an empty status element is there before the message, so a screen reader announces it', async () => {
  render(MovedBar);
  const status = screen.getByRole('status');
  expect(status).toBeEmptyDOMElement();
  positionMove.set(MOVE);
  await tick();
  expect(screen.getByRole('status')).toBe(status);
  expect(status).toHaveTextContent('Moved to 2:20 from iPad');
});

it('the focus does not go to a play button out of reach under the player (plan 1.7 Task 2)', async () => {
  h.services.dismissMove.mockImplementation(() => positionMove.set(null));
  positionMove.set(MOVE);
  document.body.insertAdjacentHTML('beforeend', '<div id="two"><div inert><button class="mini-toggle"></button></div><button class="ctl-play"></button></div>');
  render(MovedBar);
  await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }), { detail: 0 });
  await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector('#two .ctl-play')));
  document.querySelector('#two')!.remove();
});

describe('focus after the bar goes', () => {
  let play: HTMLButtonElement;
  beforeEach(() => {
    play = document.createElement('button');
    play.className = 'ctl-play';
    document.body.append(play);
    h.services.undoMove.mockImplementation(async () => positionMove.set(null));
    h.services.dismissMove.mockImplementation(() => positionMove.set(null));
    positionMove.set(MOVE);
    render(MovedBar);
  });
  afterEach(() => play.remove());

  it.each(['Undo', 'Dismiss'])('%s from the keyboard: the play button has it', async (name) => {
    const button = screen.getByRole('button', { name });
    button.focus();
    await fireEvent.click(button, { detail: 0 });
    await vi.waitFor(() => expect(play).toHaveFocus());
  });

  it.each(['Undo', 'Dismiss'])('%s with a pointer: it is not moved', async (name) => {
    const button = screen.getByRole('button', { name });
    button.focus();
    await fireEvent.click(button, { detail: 1, clientX: 500, clientY: 500 }); // away from the next test's clicks
    await tick();
    await Promise.resolve();
    expect(play).not.toHaveFocus();
  });

  it('is not taken from where the user went while Undo ran', async () => {
    let finish!: () => void;
    h.services.undoMove.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }), { detail: 0 });
    elsewhere.focus();
    positionMove.set(null);
    finish();
    await tick();
    await tick();
    expect(elsewhere).toHaveFocus();
    elsewhere.remove();
  });
});
