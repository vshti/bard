// @vitest-environment jsdom
/** Plan 1.7 Task 3: what a drag asks of the player layer, and where closing it leads. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shouldCommit } from '../../src/ui/gestures/drag';
import { playerDrag } from '../../src/ui/gestures/playerDrag';
import { leavePlayer, notePlayerEntry, playerLayer, setUnder } from '../../src/ui/playerLayer';
import { openResult, type PendingOpenResult } from '../../src/ui/stores/app';

const press = new PointerEvent('pointerdown');
const asked = { kind: 'other-device' } as unknown as PendingOpenResult;
const phase = () => get(playerLayer.phase);
const progress = () => get(playerLayer.progress);
/** jsdom: no small player, so the way is the window's height, 768. */
const WAY = window.innerHeight;

beforeEach(() => {
  vi.useFakeTimers();
  history.replaceState(null, '', '#/library');
  openResult.set(null);
  playerLayer.routeChanged(false, true);
});
afterEach(() => {
  playerLayer.routeChanged(false, true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** As gestures/drag.ts would: the length, then the start. */
function start(direction: 'up' | 'down') {
  const o = playerDrag(direction);
  const length = o.length();
  o.onStart();
  return { ...o, commits: (distance: number, velocity = 0) => shouldCommit({ distance, length, velocity }) };
}

describe('playerDrag', () => {
  it('goes up from closed and down from open, by the finger’s part of the way', () => {
    const up = start('up');
    expect(phase()).toBe('dragging');
    up.onMove(WAY / 4);
    expect(progress()).toBeCloseTo(0.25);
    expect([up.commits(WAY * 0.29), up.commits(WAY * 0.3)]).toEqual([false, true]);
    up.onCancel();
    playerLayer.routeChanged(true, true);
    const down = start('down');
    down.onMove(WAY / 4);
    expect(progress()).toBeCloseTo(0.75);
    expect([down.commits(WAY * 0.29), down.commits(WAY * 0.31)]).toEqual([false, true]);
  });

  it('up is refused unless the player is closed; down when it is', () => {
    const may = () => [playerDrag('up').canStart!(press), playerDrag('down').canStart!(press)];
    expect(may()).toEqual([true, false]);
    playerLayer.routeChanged(true);
    expect(phase()).toBe('settling');
    expect(may()).toEqual([false, true]); // it can be caught
    vi.runAllTimers();
    expect(may()).toEqual([false, true]);
    playerLayer.grab();
    expect(may()).toEqual([false, false]);
  });

  it('is refused while "which position?" is asked, also when it comes later', () => {
    openResult.set(asked);
    expect(playerDrag('up').canStart!(press)).toBe(false);
    start('up'); // the question came after the press
    expect(phase()).toBe('closed');
    openResult.set(null);
    const up = start('up');
    up.onMove(WAY / 2);
    openResult.set(asked);
    expect(phase()).toBe('settling'); // at once, with the finger still down
    up.onMove(WAY);
    up.onEnd(true);
    vi.runAllTimers();
    expect(phase()).toBe('closed');
    expect(location.hash).toBe('#/library');
  });

  it('caught on its way, what is already gone counts', () => {
    playerLayer.routeChanged(true, true);
    const first = start('down');
    first.onMove(WAY / 2);
    first.onEnd(true);
    expect(phase()).toBe('settling');
    const again = start('down');
    expect(progress()).toBeCloseTo(0.5);
    expect(again.commits(1)).toBe(true);
    expect(again.commits(1, -0.6)).toBe(false);
    again.onMove(WAY / 4);
    expect(progress()).toBeCloseTo(0.25);
  });

  describe('when the window changes its height', () => {
    const height = (px: number): void => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: px });
      window.dispatchEvent(new Event('resize'));
    };
    afterEach(() => height(WAY));
    /** Px from the top, on the way as it is now. */
    const sceneY = () => (1 - progress()) * window.innerHeight;

    it.each(['down', 'up'] as const)('a drag %s goes on, and the scene stays at the finger', (direction) => {
      playerLayer.routeChanged(direction === 'down', true);
      const d = start(direction);
      d.onMove(300);
      const y = sceneY();
      for (const by of [-60, 40]) {
        height(WAY + by);
        expect(phase()).toBe('dragging');
        expect(sceneY()).toBeCloseTo(y);
      }
      d.onMove(320);
      expect(sceneY()).toBeCloseTo(y + (direction === 'down' ? 20 : -20));
      d.onEnd(true);
      vi.runAllTimers();
      expect(phase()).toBe(direction === 'down' ? 'closed' : 'open');
    });

    it('a drag that has ended hears nothing of it', () => {
      const off = vi.spyOn(window, 'removeEventListener');
      const first = start('up');
      first.onMove(300);
      first.onCancel();
      expect(off).toHaveBeenCalledWith('resize', expect.any(Function));
      vi.runAllTimers();
      const second = start('up');
      second.onMove(100);
      const y = sceneY();
      height(WAY - 60);
      expect(sceneY()).toBeCloseTo(y);
    });
  });

  it('undone after Back, it goes on closing, and nothing navigates', () => {
    playerLayer.routeChanged(true, true);
    playerLayer.routeChanged(false); // Back
    const down = start('down');
    down.onEnd(false);
    vi.runAllTimers();
    expect(phase()).toBe('closed');
    expect(location.hash).toBe('#/library');
  });
});

describe('closing the player', () => {
  // A leave under way holds the next one off for a moment.
  beforeEach(() => void vi.advanceTimersByTime(2000));
  afterEach(() => void vi.advanceTimersByTime(2000));

  const back = () => vi.spyOn(history, 'back').mockImplementation(() => {});

  it('goes back in history to the screen that lies underneath', () => {
    const spy = back();
    setUnder('#/library');
    history.pushState(null, '', '#/player');
    notePlayerEntry('#/library');
    leavePlayer();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe('#/player');
  });

  it('sets the address when another screen, or none, came before', () => {
    const spy = back();
    for (const from of ['#/library', null]) {
      vi.advanceTimersByTime(2000);
      history.pushState(null, '', '#/player');
      const entries = history.length;
      notePlayerEntry(from);
      setUnder('#/series');
      leavePlayer();
      expect(location.hash).toBe('#/series');
      expect(history.length).toBe(entries); // in the place of the player's own entry
      expect(history.state?.from).toBeUndefined();
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('goes back once, however often it is asked before the address changes', () => {
    const spy = back();
    setUnder('#/library');
    history.pushState(null, '', '#/player');
    notePlayerEntry('#/library');
    leavePlayer();
    leavePlayer();
    expect(spy).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new HashChangeEvent('hashchange')); // it has, and the player was opened again
    leavePlayer();
    expect(spy).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(2000); // it never does: not stuck
    leavePlayer();
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('an entry keeps its first note, and what else is in it', () => {
    history.replaceState({ other: 1 }, '', '#/player');
    notePlayerEntry(null);
    notePlayerEntry('#/series'); // come back to by Back
    expect(history.state).toEqual({ other: 1, from: null });
  });
});
