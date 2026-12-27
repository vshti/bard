// @vitest-environment jsdom
/**
 * Plan 1.5 Task 4: when the Player screen wants the screen kept on. The lock
 * itself is tested in platform/web/wakeLock.test.ts; here it is a fake that
 * only remembers what it was told.
 */
import { withServices } from '../fakes/services';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { controllerState, sleepExtended } from '../../src/ui/stores/app';
import { animatedPlayer, keepScreenOn } from '../../src/ui/stores/playerPrefs';
import PlayerScreen from '../../src/ui/screens/Player.svelte';

const h = vi.hoisted(() => ({ ctx: null as unknown, wrap: (c: unknown) => c }));
h.wrap = withServices;

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.wrap(h.ctx) };
});

const MIN = 60_000;
/** What the player last asked for, and everything it asked for. */
const lock = { supported: true, on: false, set: vi.fn((on: boolean) => void (lock.on = on)), dispose: vi.fn() };
let refuse: () => void;

const setPlaying = async (playing: boolean): Promise<void> => {
  controllerState.update((s) => ({ ...s!, playing }));
  await tick();
};
const button = () => screen.queryByRole('button', { name: 'Keep screen on' });

beforeEach(() => {
  vi.useFakeTimers();
  animatedPlayer.set(false); // an hour of fake time draws the audio wave 200,000 times
  Object.assign(lock, { supported: true, on: false });
  lock.set.mockClear();
  lock.dispose.mockClear();
  keepScreenOn.set(false);
  controllerState.set({
    bookId: 'wok',
    bookMs: 10_000,
    totalMs: 90_000,
    chapterIndex: 0,
    playing: false,
    speed: 1,
    sleepRemainingMs: null,
    awaitingDecision: false,
  });
  h.ctx = {
    controller: { canSetVolume: true, setVisualizer: vi.fn(), readFrequency: vi.fn(() => 0) },
    sync: { loadBookmarks: vi.fn(async () => []) },
    createScreenLock: (opts: { onRefused: () => void }) => {
      refuse = opts.onRefused;
      return lock;
    },
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  h.ctx = null;
});

it('the button turns the lock on and off, playing or paused', async () => {
  render(PlayerScreen);
  expect(lock.on).toBe(false);
  await fireEvent.click(button()!);
  expect(lock.on).toBe(true);
  await setPlaying(true);
  expect(lock.on).toBe(true);
  await fireEvent.click(button()!);
  expect(lock.on).toBe(false);
});

it('leaving the player disposes the lock and keeps the preference', () => {
  keepScreenOn.set(true);
  const { unmount } = render(PlayerScreen);
  expect(lock.on).toBe(true);
  unmount();
  expect(lock.dispose).toHaveBeenCalledTimes(1);
  expect(get(keepScreenOn)).toBe(true);
});

it('only an open player keeps the screen on, not one on its way (plan 1.7 Task 2)', async () => {
  keepScreenOn.set(true);
  const { rerender } = render(PlayerScreen, { phase: 'settling' });
  expect(lock.on).toBe(false);
  await rerender({ phase: 'open' });
  expect(lock.on).toBe(true);
  await rerender({ phase: 'dragging' });
  expect(lock.on).toBe(false);
});

it('10 minutes after a pause the screen may sleep, and playing wakes it again', async () => {
  keepScreenOn.set(true);
  render(PlayerScreen);
  await setPlaying(true);
  vi.advanceTimersByTime(60 * MIN);
  expect(lock.on).toBe(true);
  await setPlaying(false);
  vi.advanceTimersByTime(10 * MIN - 1);
  expect(lock.on).toBe(true);
  vi.advanceTimersByTime(1);
  expect(lock.on).toBe(false);
  expect(get(keepScreenOn)).toBe(true);
  await setPlaying(true);
  expect(lock.on).toBe(true);
});

it('each pause has its own 10 minutes', async () => {
  keepScreenOn.set(true);
  render(PlayerScreen);
  vi.advanceTimersByTime(9 * MIN);
  await setPlaying(true);
  await setPlaying(false);
  vi.advanceTimersByTime(9 * MIN);
  expect(lock.on).toBe(true);
  vi.advanceTimersByTime(MIN);
  expect(lock.on).toBe(false);
});

it('turning it on during a long pause gives it 10 minutes (R19)', async () => {
  render(PlayerScreen);
  vi.advanceTimersByTime(11 * MIN);
  await fireEvent.click(button()!);
  expect(lock.on).toBe(true);
  vi.advanceTimersByTime(10 * MIN - 1);
  expect(lock.on).toBe(true);
  vi.advanceTimersByTime(1);
  expect(lock.on).toBe(false);
});

it('position updates during a pause do not start the 10 minutes again', async () => {
  keepScreenOn.set(true);
  render(PlayerScreen);
  vi.advanceTimersByTime(9 * MIN);
  controllerState.update((s) => ({ ...s!, bookMs: 20_000 }));
  await tick();
  vi.advanceTimersByTime(MIN);
  expect(lock.on).toBe(false);
});

it('a pause that outlasted 10 minutes with its timers asleep ends before the lock hears the page is back', () => {
  keepScreenOn.set(true);
  render(PlayerScreen);
  lock.set.mockClear();
  // The clock moves on, the timers do not: a suspended page.
  vi.setSystemTime(Date.now() + 11 * MIN);
  let atDocument: boolean | undefined;
  const onDocument = (): void => void (atDocument = lock.on);
  document.addEventListener('visibilitychange', onDocument);
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  document.removeEventListener('visibilitychange', onDocument);
  expect(atDocument).toBe(false);
  expect(lock.set).not.toHaveBeenCalledWith(true);
});

it('a refusal turns the button off and says so', async () => {
  keepScreenOn.set(true);
  render(PlayerScreen);
  refuse();
  await tick();
  expect(get(keepScreenOn)).toBe(false);
  expect(button()).toHaveAttribute('aria-pressed', 'false');
  const toast = screen.getByText("Your device didn't allow this");
  expect(toast).toHaveAttribute('role', 'status');
  // Hidden controls would hide it too.
  expect(toast.closest('.tool-row')).toBeNull();
});

it('with nothing open the screen is not kept on', () => {
  keepScreenOn.set(true);
  controllerState.set(null);
  render(PlayerScreen);
  expect(lock.on).toBe(false);
});

it.each(['the platform cannot do it', 'the platform has no lock at all'])('no button when %s', (why) => {
  if (why === 'the platform cannot do it') lock.supported = false;
  else delete (h.ctx as { createScreenLock?: unknown }).createScreenLock;
  render(PlayerScreen);
  expect(button()).toBeNull();
});

it('the place for that message is there, and empty, from the start', async () => {
  keepScreenOn.set(true);
  const { container } = render(PlayerScreen);
  const places = [...container.querySelectorAll('[role="status"]')].filter((el) => !el.closest('.tool-row'));
  expect(places).toHaveLength(1);
  expect(places[0]!.textContent).toBe('');
  refuse();
  await tick();
  expect(places[0]).toHaveTextContent("Your device didn't allow this");
});

it('says that a shake gave the sleep timer more, once, and nothing of one from before (plan 3.2)', async () => {
  sleepExtended.set(40 * MIN);
  render(PlayerScreen);
  await tick();
  expect(screen.queryByText(/Sleep timer \+/)).toBeNull();
  sleepExtended.set(14 * MIN + 5_000);
  await tick();
  expect(screen.getByText('Sleep timer +10 min · 14:05 left')).toBeInTheDocument();
  vi.advanceTimersByTime(3_000);
  await tick();
  expect(screen.queryByText(/Sleep timer \+/)).toBeNull();
  sleepExtended.set(24 * MIN + 1);
  await tick();
  expect(screen.getByText('Sleep timer +10 min · 24:00 left')).toBeInTheDocument();
});
