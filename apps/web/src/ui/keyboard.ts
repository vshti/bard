/**
 * Plan 3.1 Task 11: Android's keyboard makes the page lower, and the small player and the tabs rise with its edge.
 * A field under them counts as visible for the browser, which then leaves it there.
 */
const MIN_KEYBOARD_PX = 120;
const TYPED_INTO = 'textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=button])';

/** Android's keyboard may be there. */
export const isTyping = (): boolean => document.activeElement?.matches(TYPED_INTO) ?? false;

export function keepFieldInView(): () => void {
  let width = window.innerWidth;
  /** Without a keyboard. */
  let full = window.innerHeight;
  const onResize = (): void => {
    full = window.innerWidth === width ? Math.max(full, window.innerHeight) : window.innerHeight;
    width = window.innerWidth;
    const field = document.activeElement;
    // Not only the first time: Android says it twice, and the page is laid out anew by the second. A frame later
    // a sheet has its new height too.
    if (full - window.innerHeight > MIN_KEYBOARD_PX && field?.matches(TYPED_INTO)) requestAnimationFrame(() => field.scrollIntoView({ block: 'center' }));
  };
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}
