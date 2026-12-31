// @vitest-environment jsdom
import { get } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';
import { canSlideFrom } from '../../src/ui/reader/bookView';
import { brightness, createSlide, levelOf, lightOf, setSlidesBrightness, veilOf } from '../../src/ui/reader/brightness';

beforeEach(() => brightness.set(null));

it('begins only at the left or right, away from the top and the bottom', () => {
  expect(canSlideFrom(10, 400, 390, 800)).toBe(true);
  expect(canSlideFrom(380, 400, 390, 800)).toBe(true);
  expect(canSlideFrom(100, 400, 390, 800)).toBe(false);
  expect(canSlideFrom(290, 400, 390, 800)).toBe(false);
  expect(canSlideFrom(-5, 400, 390, 800)).toBe(false);
  expect(canSlideFrom(395, 400, 390, 800)).toBe(false);
  expect(canSlideFrom(10, 40, 390, 800)).toBe(false);
  expect(canSlideFrom(10, 780, 390, 800)).toBe(false);
  expect(canSlideFrom(170, 400, 1200, 800)).toBe(false);
  expect(canSlideFrom(1030, 400, 1200, 800)).toBe(false);
});

it('never turns the screen off, and never makes a page black', () => {
  expect(lightOf(0)).toBeGreaterThan(0);
  expect(veilOf(0)).toBeLessThan(0.9);
  expect(veilOf(null)).toBe(0);
  for (const level of [0.2, 0.5, 1]) expect(levelOf(lightOf(level))).toBeCloseTo(level);
});

it('a second slide goes on from the first', () => {
  const slide = createSlide(undefined);
  slide.start();
  slide.by(-0.3);
  slide.end();
  slide.start();
  slide.by(-0.3);
  expect(get(brightness)).toBeCloseTo(0.4);
  slide.by(-5);
  expect(get(brightness)).toBe(0);
});

it('a device that answers after the finger has gone changes nothing', async () => {
  let answer = (_: number): void => {};
  const slide = createSlide({ now: () => new Promise((r) => (answer = r)), set: vi.fn() });
  slide.start();
  slide.by(0.3);
  slide.end();
  answer(0.5);
  await Promise.resolve();
  await Promise.resolve();
  expect(get(brightness)).toBeNull();
});

it('turned off, the screen is its own again', () => {
  brightness.set(0.3);
  setSlidesBrightness(false);
  expect(get(brightness)).toBeNull();
  setSlidesBrightness(true);
});
