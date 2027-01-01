// @vitest-environment jsdom
/**
 * Plan 1.3 Task 0: player preferences — three stores backed by localStorage.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

it('defaults are auto, animated, 0', async () => {
  const { controlsMode, animatedPlayer, tapHintCount } = await import('../../src/ui/stores/playerPrefs');
  expect(get(controlsMode)).toBe('auto');
  expect(get(animatedPlayer)).toBe(true);
  expect(get(tapHintCount)).toBe(0);
});

it("a stored 'pin' is read back", async () => {
  localStorage.setItem('bard-player-controls', 'pin');
  const { controlsMode } = await import('../../src/ui/stores/playerPrefs');
  expect(get(controlsMode)).toBe('pin');
});

it('an invalid stored value falls back to the default', async () => {
  localStorage.setItem('bard-player-controls', 'bogus');
  localStorage.setItem('bard-animated-player', 'yes-please');
  const { controlsMode, animatedPlayer } = await import('../../src/ui/stores/playerPrefs');
  expect(get(controlsMode)).toBe('auto');
  expect(get(animatedPlayer)).toBe(true);
});

it('a change is written to localStorage', async () => {
  const { controlsMode, animatedPlayer, tapHintCount } = await import('../../src/ui/stores/playerPrefs');
  controlsMode.set('pin');
  expect(localStorage.getItem('bard-player-controls')).toBe('pin');
  animatedPlayer.set(false);
  expect(localStorage.getItem('bard-animated-player')).toBe('false');
  tapHintCount.set(3);
  expect(localStorage.getItem('bard-tap-hint-count-2')).toBe('3');
});

it('the player background defaults to the cover, is saved, and ignores nonsense (plan 1.4 Task 5)', async () => {
  const first = await import('../../src/ui/stores/playerPrefs');
  expect(get(first.playerBackground)).toBe('cover');
  first.playerBackground.set('minimal');
  expect(localStorage.getItem('bard-player-background')).toBe('minimal');
  vi.resetModules();
  expect(get((await import('../../src/ui/stores/playerPrefs')).playerBackground)).toBe('minimal');
  localStorage.setItem('bard-player-background', 'purple');
  vi.resetModules();
  expect(get((await import('../../src/ui/stores/playerPrefs')).playerBackground)).toBe('cover');
});

it('keep the screen on is off by default, is saved, and ignores nonsense (plan 1.5 Task 4)', async () => {
  const load = async () => (await import('../../src/ui/stores/playerPrefs')).keepScreenOn;
  const first = await load();
  expect(get(first)).toBe(false);
  first.set(true);
  expect(localStorage.getItem('bard-keep-screen-on')).toBe('true');
  vi.resetModules();
  expect(get(await load())).toBe(true);
  localStorage.setItem('bard-keep-screen-on', 'perhaps');
  vi.resetModules();
  expect(get(await load())).toBe(false);
});

it('keep the screen on works in memory when storage fails (plan 1.5 Task 4)', async () => {
  const boom = () => {
    throw new Error('blocked');
  };
  const spies = [vi.spyOn(Storage.prototype, 'getItem').mockImplementation(boom), vi.spyOn(Storage.prototype, 'setItem').mockImplementation(boom)];
  try {
    const { keepScreenOn } = await import('../../src/ui/stores/playerPrefs');
    keepScreenOn.set(true);
    expect(get(keepScreenOn)).toBe(true);
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
});

it('the text in the player fits the screen until something else is chosen, and a choice stays', async () => {
  const load = async () => {
    vi.resetModules();
    return (await import('../../src/ui/stores/playerPrefs')).textPlace;
  };
  const first = await load();
  expect(get(first)).toBe('auto');
  expect(localStorage.getItem('bard-text-beside-cover')).toBeNull();
  first.set('off');
  expect(get(await load())).toBe('off');
  for (const [was, now] of [['false', 'off'], ['true', 'beside'], ['under', 'under'], ['nonsense', 'auto']] as const) {
    localStorage.setItem('bard-text-beside-cover', was);
    expect(get(await load())).toBe(now);
  }
});
