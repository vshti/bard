/** How long, and how near, a second tap still belongs to the first. */
const DOUBLE_TAP_MS = 400;
const DOUBLE_TAP_PX = 30;

/**
 * A bar goes as soon as one of its buttons is pressed, so the second tap of a double
 * tap would land on what was under it: a book tile, the resting player, the page of a book.
 */
export function swallowSecondTap(first: MouseEvent): void {
  if (first.detail === 0) return; // pressed from the keyboard
  const swallow = (e: MouseEvent): void => {
    if (Math.hypot(e.clientX - first.clientX, e.clientY - first.clientY) > DOUBLE_TAP_PX) return;
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('pointerdown', swallow, true);
  window.addEventListener('click', swallow, true);
  setTimeout(() => {
    window.removeEventListener('pointerdown', swallow, true);
    window.removeEventListener('click', swallow, true);
  }, DOUBLE_TAP_MS);
}
