import { tick } from 'svelte';

/**
 * A sheet gives focus back to the tile or button that had it. A tile may be gone by then (the book moved into a series):
 * then the page gets it, so that Tab goes on from there and not from the top of the window.
 */
export async function returnFocus(): Promise<void> {
  await tick();
  if (document.activeElement && document.activeElement !== document.body) return;
  const player = document.querySelector<HTMLElement>('.player');
  if (player) {
    player.focus({ preventScroll: true });
    return;
  }
  const page = document.querySelector<HTMLElement>('.content');
  if (!page) return;
  page.tabIndex = -1;
  page.addEventListener('blur', () => page.removeAttribute('tabindex'), { once: true });
  page.focus({ preventScroll: true });
}

/** A field that is not what its sheet is opened for: on a touch screen the keyboard only comes once it is tapped. */
export const waits = (el: HTMLElement): boolean => el.hasAttribute('data-waits') && !!window.matchMedia?.('(pointer: coarse)').matches;
