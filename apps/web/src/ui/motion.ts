/** Whether anything may move: the device can ask for less, and on an e-ink screen every step of a movement stays to be seen. */
import { isEInk } from './stores/eInk';

export const reducedMotion = (): boolean =>
  isEInk() || (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
