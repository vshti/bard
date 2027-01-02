// @vitest-environment jsdom
/**
 * Plan 1.3 Task 5: AudioWave component tests. The line is the wave itself:
 * flat when paused or silent, and never a flat line beside a moving wave.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import AudioWave from '../../src/ui/components/player/AudioWave.svelte';

// ---------------------------------------------------------------- fake context with visualizer spies

const h = vi.hoisted(() => ({ ctx: null as unknown }));

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

type FakeCtx = {
  controller: {
    setVisualizer: ReturnType<typeof vi.fn>;
    readFrequency: ReturnType<typeof vi.fn>;
  };
};

function makeFakeCtx(): FakeCtx {
  return {
    controller: {
      setVisualizer: vi.fn(),
      // Return sampleRate 44100 and fill `into` with zeros (silent).
      readFrequency: vi.fn((into: Uint8Array) => {
        into.fill(0);
        return 44100;
      }),
    },
  };
}

// ---------------------------------------------------------------- setup

beforeEach(() => {
  h.ctx = makeFakeCtx();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  h.ctx = null;
});

// ---------------------------------------------------------------- tests

describe('AudioWave', () => {
  it('wave asks for the visualizer on mount and releases it on unmount', () => {
    const ctx = h.ctx as FakeCtx;
    render(AudioWave, { props: { animated: true, playing: true, color: '#8b7ff0' } });

    // On mount, setVisualizer(true) should have been called.
    expect(ctx.controller.setVisualizer).toHaveBeenCalledWith(true);

    // Unmount should call setVisualizer(false).
    cleanup();
    expect(ctx.controller.setVisualizer).toHaveBeenCalledWith(false);
  });

  /** Draws into a list: the heights of each stroked line, null for an empty canvas. */
  function watchCanvas() {
    let path: number[] = [];
    let stroked: string[] = [];
    const state = { line: null as number[] | null, frames: [] as FrameRequestCallback[], rects: 0, tints: [] as string[] };
    const c = {
      set strokeStyle(stops: string[]) { stroked = stops; },
      createLinearGradient: () => Object.assign([] as string[], { addColorStop(this: string[], _at: number, colour: string) { this.push(colour); } }),
      beginPath: () => { path = []; },
      moveTo: (_x: number, y: number) => { path.push(y); },
      lineTo: (_x: number, y: number) => { path.push(y); },
      quadraticCurveTo: (_cx: number, _cy: number, _x: number, y: number) => { path.push(y); },
      closePath: () => {},
      fill: () => {},
      fillRect: () => { state.rects++; },
      stroke: () => { state.line = path; state.tints = stroked; },
      clearRect: () => { state.line = null; },
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(c as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 200 } as DOMRect);
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => state.frames.push(f));
    vi.stubGlobal('cancelAnimationFrame', () => { state.frames = []; });
    const run = (n: number): void => {
      for (let i = 0; i < n; i++) state.frames.splice(0).forEach((f) => f(0));
    };
    return { state, run };
  }
  const alphas = (stops: string[]): number[] => stops.map((stop) => Number(stop.match(/, ([\d.]+)\)$/)![1]));
  const rise = (line: number[] | null): number => Math.max(...line!) - Math.min(...line!);
  const sound = (level: number, rate = 44100) => (into: Uint8Array) => { into.fill(level); return rate; };
  const color = '#8b7ff0';

  it('the line follows the sound, and lies flat once it is silent', () => {
    const { state, run } = watchCanvas();
    const { readFrequency } = (h.ctx as FakeCtx).controller;
    readFrequency.mockImplementation(sound(200));
    render(AudioWave, { props: { animated: true, playing: true, color } });
    run(30);
    expect(rise(state.line)).toBeGreaterThan(50);
    expect(state.rects).toBe(0); // no second line along the bottom
    readFrequency.mockImplementation(sound(0));
    run(120);
    expect(rise(state.line)).toBeLessThan(0.5);
  });

  it('no flat stretch stays along the bottom beside a moving wave', () => {
    const { state, run } = watchCanvas();
    const { readFrequency } = (h.ctx as FakeCtx).controller;
    // Low voices only: the right half of the wave has nothing.
    readFrequency.mockImplementation((into: Uint8Array) => { into.fill(0).fill(200, 0, 25); return 44100; });
    render(AudioWave, { props: { animated: true, playing: true, color } });
    run(30);
    const shown = alphas(state.tints);
    expect(Math.max(...shown)).toBeCloseTo(0.45);
    expect(shown.at(-1)).toBe(0);
    readFrequency.mockImplementation(sound(0));
    run(120);
    expect(Math.min(...alphas(state.tints))).toBeCloseTo(0.45);
  });

  it('a paused book has a flat line, also when nothing can be measured', () => {
    const { state, run } = watchCanvas();
    (h.ctx as FakeCtx).controller.readFrequency.mockImplementation(sound(0, 0));
    render(AudioWave, { props: { animated: true, playing: false, color } });
    run(5);
    expect(rise(state.line)).toBe(0);
  });

  it('no line while a book plays whose sound cannot be measured', async () => {
    const { state, run } = watchCanvas();
    (h.ctx as FakeCtx).controller.readFrequency.mockImplementation(sound(0, 0));
    const { rerender } = render(AudioWave, { props: { animated: true, playing: true, color } });
    run(60);
    expect(state.line).toBeNull();
    await rerender({ playing: false });
    run(60);
    expect(rise(state.line)).toBe(0);
  });

  it('with the animation off: no line while playing, a flat one when paused', async () => {
    const { state } = watchCanvas();
    const { rerender } = render(AudioWave, { props: { animated: false, playing: true, color } });
    expect(state.line).toBeNull();
    await rerender({ playing: false });
    expect(rise(state.line)).toBe(0);
    await rerender({ playing: true });
    expect(state.line).toBeNull();
  });

  it('a wave caught in motion stays while the player is dragged', async () => {
    const { state, run } = watchCanvas();
    (h.ctx as FakeCtx).controller.readFrequency.mockImplementation(sound(200));
    const { rerender } = render(AudioWave, { props: { animated: true, playing: true, color } });
    run(30);
    await rerender({ animated: false });
    expect(rise(state.line)).toBeGreaterThan(50);
  });

  it('is fainter behind the controls while it moves, and not at a standstill', async () => {
    const { container, rerender } = render(AudioWave, { props: { animated: true, playing: true, color } });
    const wave = container.querySelector('.audio-wave')!;
    expect(wave).not.toHaveClass('faint');
    await rerender({ behind: true });
    expect(wave).toHaveClass('faint');
    await rerender({ playing: false });
    expect(wave).not.toHaveClass('faint');
  });
});
