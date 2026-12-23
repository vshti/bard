// @vitest-environment jsdom
/** Plan 1.7 Task 4: a sheet and the chapter drawer, dragged closed. Real layouts are in tests/e2e/sheetDrag.spec.ts. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Sheet from '../../src/ui/components/Sheet.svelte';
import ChapterDrawer from '../../src/ui/components/player/ChapterDrawer.svelte';
import { settleMs } from '../../src/ui/playerLayer';

const SIZE = 400;
const body = createRawSnippet(() => ({ render: () => '<div><p>Some text</p><button>Choose</button><input aria-label="Name"></div>' }));

let now = 0;
function pointer(el: EventTarget, name: string, x: number, y: number, id = 1): void {
  const buttons = name === 'pointerup' ? 0 : 1;
  const e = new PointerEvent(name, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: id, pointerType: 'touch', buttons });
  Object.defineProperty(e, 'timeStamp', { value: (now += 200) }); // slow: never a flick
  el.dispatchEvent(e);
}

const down = { x: 0, y: 1 };
const right = { x: 1, y: 0 };
/** Presses and moves `px` past the slop. */
function hold(el: Element, px: number, way = down): void {
  pointer(el, 'pointerdown', 0, 0);
  pointer(el, 'pointermove', way.x * 10, way.y * 10);
  pointer(el, 'pointermove', way.x * (10 + px), way.y * (10 + px));
}
function letGo(px: number, way = down): void {
  pointer(window, 'pointerup', way.x * (10 + px), way.y * (10 + px));
}
function dragged(el: Element, px: number, way = down): void {
  hold(el, px, way);
  letGo(px, way);
}

const onClose = vi.fn();
const panel = () => document.querySelector<HTMLElement>('.sheet, .drawer')!;
const backdrop = () => document.querySelector<HTMLElement>('.sheet-backdrop')!;
const head = () => document.querySelector('.sheet-head')!;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Nothing of a drag is left. */
const atRest = () => {
  expect(panel().getAttribute('style') ?? '').toBe('');
  expect(backdrop()?.getAttribute('style') ?? '').toBe('');
};

const openSheet = (props = {}) => render(Sheet, { props: { open: true, title: 'Things', onClose, children: body, ...props } });

beforeEach(() => {
  vi.useFakeTimers();
  onClose.mockReset();
  for (const name of ['offsetWidth', 'offsetHeight'] as const) vi.spyOn(HTMLElement.prototype, name, 'get').mockReturnValue(SIZE);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** While a panel goes out. `fireEvent` answers false when the key was prevented. */
async function onlyItsKeys(): Promise<void> {
  for (const key of ['Enter', ' ', 'Tab', 'Escape']) expect(await fireEvent.keyDown(window, { key }), key).toBe(false);
  for (const init of [{ key: 'F5' }, { key: 'r', ctrlKey: true }, { key: 'r', metaKey: true }, { key: 'Tab', ctrlKey: true }, { key: 'Enter', altKey: true }, { key: 'a' }]) {
    expect(await fireEvent.keyDown(window, init), JSON.stringify(init)).toBe(true);
  }
  expect(onClose).not.toHaveBeenCalled();
}

describe('Sheet', () => {
  it.each([
    ['its header', head],
    ['its text', () => screen.getByText('Some text')],
    ['a button in it', () => screen.getByText('Choose')],
  ])('follows from %s, the backdrop fades, and closes once', async (_, from) => {
    const view = openSheet();
    onClose.mockImplementation(() => void view.rerender({ open: false }));
    hold(from(), SIZE / 2);
    expect(panel().style.transform).toBe(`translateY(${SIZE / 2}px)`);
    expect(backdrop().style.opacity).toBe('0.5');
    letGo(SIZE / 2);
    expect(panel().style.transform).toBe(`translateY(${SIZE}px)`);
    await wait(settleMs(0.5) - 1);
    expect(onClose).not.toHaveBeenCalled();
    await wait(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(panel()).toBeNull();
    expect(document.documentElement).not.toHaveClass('sheet-open');
    await wait(2000);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('springs back early, on a second finger, and from no input at all', async () => {
    openSheet();
    dragged(head(), SIZE * 0.29);
    expect(panel().style.transform).toBe('translateY(0px)');
    await wait(1000);
    atRest();
    hold(head(), SIZE / 2);
    pointer(head(), 'pointerdown', 0, 0, 2);
    await wait(1000);
    atRest();
    dragged(screen.getByLabelText('Name'), SIZE);
    atRest();
    await wait(1000);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('comes back when the parent keeps it open, and can be dragged again', async () => {
    openSheet();
    for (const times of [1, 2]) {
      dragged(head(), SIZE / 2);
      await wait(2000);
      expect(onClose).toHaveBeenCalledTimes(times);
      expect(panel()).toBeInTheDocument();
      atRest();
    }
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('Escape, ✕ and the backdrop do not close it again while it goes', async () => {
    openSheet();
    dragged(head(), SIZE / 2);
    await wait(60); // the drag's own click is over
    await fireEvent.keyDown(window, { key: 'Escape' });
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await fireEvent.click(backdrop());
    expect(onClose).not.toHaveBeenCalled();
    await wait(2000);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('only the keys that would work in it are held back while it goes', async () => {
    openSheet();
    dragged(head(), SIZE / 2);
    await onlyItsKeys();
  });

  it.each(['held', 'going'])('closed by its parent while %s, it calls nothing and leaves nothing', async (when) => {
    const view = openSheet();
    hold(head(), SIZE / 2);
    if (when === 'going') letGo(SIZE / 2);
    await view.rerender({ open: false });
    expect(panel()).toBeNull();
    expect(document.documentElement).not.toHaveClass('sheet-open');
    if (when === 'held') letGo(SIZE / 2);
    await wait(2000);
    expect(onClose).not.toHaveBeenCalled();
    // The next one is whole.
    await view.rerender({ open: true });
    atRest();
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('with reduced motion it follows, and ends at once', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ matches: query.includes('reduced-motion') }) as MediaQueryList);
    openSheet();
    dragged(head(), 40);
    atRest();
    hold(head(), SIZE / 2);
    expect(panel().style.transform).toBe(`translateY(${SIZE / 2}px)`);
    letGo(SIZE / 2);
    expect(onClose).toHaveBeenCalledTimes(1);
    await wait(0);
    atRest(); // the parent kept it open
  });

  it('that nobody can close does not move', () => {
    openSheet({ onClose: undefined });
    hold(head(), SIZE / 2);
    atRest();
    letGo(SIZE / 2);
  });
});

describe('ChapterDrawer', () => {
  const open = () => render(ChapterDrawer, { props: { open: true, onClose } });

  it('follows to the right and closes once', async () => {
    open();
    const tab = screen.getByRole('tab', { name: 'Bookmarks' });
    hold(tab, SIZE / 2, right);
    expect(panel().style.transform).toBe(`translateX(${SIZE / 2}px)`);
    letGo(SIZE / 2, right);
    await wait(60);
    await fireEvent.keyDown(window, { key: 'Escape' });
    await fireEvent.click(document.querySelector('.drawer-backdrop')!);
    await wait(2000);
    expect(onClose).toHaveBeenCalledTimes(1);
    atRest(); // still open: it came back
  });

  it('only the keys that would work in it are held back while it goes', async () => {
    open();
    dragged(panel(), SIZE / 2, right);
    await onlyItsKeys();
  });

  it('springs back early and does not move downwards', async () => {
    open();
    dragged(panel(), SIZE * 0.2, right);
    await wait(1000);
    atRest();
    hold(panel(), SIZE, down);
    atRest();
    letGo(SIZE, down);
    await wait(1000);
    expect(onClose).not.toHaveBeenCalled();
  });
});
