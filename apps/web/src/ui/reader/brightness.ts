/**
 * How bright the page is, by a finger that slides up or down on its left or right side. An app sets the screen itself; a web
 * page can only be drawn darker. It lasts until Bard is closed: a dark page of last night would puzzle in the sun.
 */
import { get, writable, type Readable, type Writable } from 'svelte/store';
import type { ScreenLight } from '../../platform/types';
import { SLIDE_BRIGHTNESS_KEY } from '../../platform/web/storageKeys';
import { chosen } from '../stores/eInk';

/** From 0 to 1, as the eye sees it. Null: as bright as the device is by itself. */
export const brightness: Writable<number | null> = writable(null);

const choice = chosen(SLIDE_BRIGHTNESS_KEY, ['true', 'false']);
/** Of this device, and on until it is turned off. */
export const slidesBrightness: Readable<boolean> = { subscribe: (run) => choice.subscribe((c) => run(c !== 'false')) };
export function setSlidesBrightness(on: boolean): void {
  choice.set(on ? 'true' : 'false');
  if (!on) brightness.set(null);
}

/** The darkest page can still be read. */
const DARKEST_VEIL = 0.7;
export const veilOf = (level: number | null): number => (level === null ? 0 : (1 - level) * DARKEST_VEIL);

/** The eye sees half the light as much more than half as bright. */
const EYE = 2.2;
/** At 0 some screens go off. */
const LEAST_LIGHT = 0.01;
export const lightOf = (level: number): number => Math.max(LEAST_LIGHT, level ** EYE);
export const levelOf = (light: number): number => clamp(light) ** (1 / EYE);

const clamp = (n: number): number => Math.min(1, Math.max(0, n));

/** One finger's way. `by` is how far it went up, 1 being from the darkest to the brightest. */
export function createSlide(light: ScreenLight | undefined): { start(): void; by(share: number): void; end(): void } {
  /** Where it began. Null until the device has told how bright it is. */
  let from: number | null = null;
  let share = 0;
  let slide = 0;
  const apply = (): void => {
    if (from === null) return;
    const to = clamp(from + share);
    // A page is never brighter than its screen.
    brightness.set(!light && to === 1 ? null : to);
  };
  return {
    start() {
      const mine = ++slide;
      share = 0;
      from = get(brightness) ?? (light ? null : 1);
      if (from !== null || !light) return;
      const begin = (now: number): void => {
        if (mine !== slide) return;
        from = now;
        if (share) apply();
      };
      light.now().then((now) => begin(levelOf(now)), () => begin(0.5));
    },
    by(s) {
      share = s;
      apply();
    },
    end() {
      // An answer that comes only now is too late to move anything.
      if (from === null) slide++;
    },
  };
}
