// @vitest-environment jsdom
/**
 * Plan 1.3 Task 5: AudioWave component tests.
 *
 * Two tests:
 *  1. "wave asks for the visualizer on mount and releases it on unmount"
 *  2. "wave draws only the base line when readFrequency returns 0"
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
  h.ctx = null;
});

// ---------------------------------------------------------------- tests

describe('AudioWave', () => {
  it('wave asks for the visualizer on mount and releases it on unmount', () => {
    const ctx = h.ctx as FakeCtx;
    render(AudioWave, { props: { animated: true, color: '#8b7ff0' } });

    // On mount, setVisualizer(true) should have been called.
    expect(ctx.controller.setVisualizer).toHaveBeenCalledWith(true);

    // Unmount should call setVisualizer(false).
    cleanup();
    expect(ctx.controller.setVisualizer).toHaveBeenCalledWith(false);
  });

  it('wave draws only the base line when readFrequency returns 0', () => {
    // Stub canvas context to track drawing calls.
    const fillRectCalls: Array<[number, number, number, number]> = [];
    const beginPathCalls: number[] = [];
    const moveToCalls: number[] = [];
    const lineToCalls: number[] = [];
    const quadraticCurveToCalls: number[] = [];
    const fillCalls: number[] = [];

    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, contextId: string, ...args: unknown[]): unknown {
      if (contextId === '2d') {
        return {
          canvas: this,
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          shadowBlur: 0,
          shadowColor: '',
          globalAlpha: 1,
          createLinearGradient: () => ({
            addColorStop: () => {},
          }),
          beginPath: () => { beginPathCalls.push(1); },
          moveTo: () => { moveToCalls.push(1); },
          lineTo: () => { lineToCalls.push(1); },
          quadraticCurveTo: () => { quadraticCurveToCalls.push(1); },
          fill: () => { fillCalls.push(1); },
          stroke: () => {},
          fillRect: (x: number, y: number, w: number, h: number) => {
            fillRectCalls.push([x, y, w, h]);
          },
          clearRect: () => {},
          closePath: () => {},
          arc: () => {},
          rect: () => {},
          save: () => {},
          restore: () => {},
          translate: () => {},
          scale: () => {},
          rotate: () => {},
          setTransform: () => {},
          resetTransform: () => {},
        };
      }
      return originalGetContext.call(this, contextId as '2d', ...args);
    } as typeof HTMLCanvasElement.prototype.getContext;

    const { container } = render(AudioWave, { props: { animated: true, color: '#8b7ff0' } });

    // The wave should have drawn something. Check that fillRect was called for the base line.
    // Base line is a fillRect at the bottom of the canvas.
    expect(fillRectCalls.length).toBeGreaterThanOrEqual(1);

    // When readFrequency returns all zeros, there should be no curve fill (quadraticCurveTo calls).
    // The wave only draws curves when levels are non-zero; with silent audio, only the base line appears.
    expect(quadraticCurveToCalls.length).toBe(0);

    // Restore the original getContext.
    HTMLCanvasElement.prototype.getContext = originalGetContext;
  });
});