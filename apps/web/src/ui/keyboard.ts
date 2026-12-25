/**
 * Plan 3.1 Task 11: Android's keyboard makes the page lower, and the small player and the tabs rise with its edge.
 * A field under them counts as visible for the browser, which then leaves it there.
 */
const MIN_KEYBOARD_PX = 120;
const TYPED_INTO = 'textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=button])';

export function keepFieldInView(): () => void {
  let { innerWidth: width, innerHeight: height } = window;
  const onResize = (): void => {
    const came = window.innerWidth === width && height - window.innerHeight > MIN_KEYBOARD_PX;
    ({ innerWidth: width, innerHeight: height } = window);
    const field = document.activeElement;
    // A frame later: a sheet has its new height by then.
    if (came && field?.matches(TYPED_INTO)) requestAnimationFrame(() => field.scrollIntoView({ block: 'center' }));
  };
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}
