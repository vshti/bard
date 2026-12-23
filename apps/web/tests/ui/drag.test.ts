// @vitest-environment jsdom
/**
 * Plan 1.7 Task 1: recognising a drag.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drag, draggable, shouldCommit, type DragOptions } from '../../src/ui/gestures/drag';

type At = {
  x?: number;
  y?: number;
  t?: number;
  id?: number;
  type?: 'mouse' | 'touch';
  button?: number;
  buttons?: number;
};

function pointer(el: EventTarget, name: string, at: At = {}): PointerEvent {
  const e = new PointerEvent(name, {
    bubbles: true,
    cancelable: true,
    clientX: at.x ?? 0,
    clientY: at.y ?? 0,
    pointerId: at.id ?? 1,
    pointerType: at.type ?? 'touch',
    button: at.button ?? 0,
    buttons: at.buttons ?? (name === 'pointerup' ? 0 : 1),
  });
  // Events made in one go would share a moment, and every move be a flick.
  Object.defineProperty(e, 'timeStamp', { value: at.t ?? 0 });
  el.dispatchEvent(e);
  return e;
}

function touchmove(el: EventTarget, x: number, y: number): Event {
  const e = new Event('touchmove', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'touches', { value: [{ clientX: x, clientY: y }] });
  el.dispatchEvent(e);
  return e;
}

function click(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

/** jsdom lays nothing out: a scroller's sizes are stated here. */
function scroller(el: HTMLElement, axis: 'x' | 'y', at: { pos: number; size: number; view: number }) {
  el.style[axis === 'y' ? 'overflowY' : 'overflowX'] = 'auto';
  const names = axis === 'y' ? ['scrollTop', 'scrollHeight', 'clientHeight'] : ['scrollLeft', 'scrollWidth', 'clientWidth'];
  const state = { ...at };
  Object.defineProperty(el, names[0]!, { configurable: true, get: () => state.pos });
  Object.defineProperty(el, names[1]!, { configurable: true, get: () => state.size });
  Object.defineProperty(el, names[2]!, { configurable: true, get: () => state.view });
  return state;
}

let node: HTMLDivElement;
let action: ReturnType<typeof drag> | undefined;

function callbacks() {
  return { onStart: vi.fn(), onMove: vi.fn(), onEnd: vi.fn(), onCancel: vi.fn() };
}

function attach(extra: Partial<DragOptions> = {}) {
  const cb = callbacks();
  const options: DragOptions = { direction: 'down', length: () => 100, ...cb, ...extra };
  action = drag(node, options);
  return { ...cb, options };
}

function add<K extends keyof HTMLElementTagNameMap>(tag: K, parent: Element = node): HTMLElementTagNameMap[K] {
  return parent.appendChild(document.createElement(tag));
}

beforeEach(() => {
  vi.useFakeTimers();
  node = document.body.appendChild(document.createElement('div'));
});

afterEach(() => {
  // A release ends whatever a test left pressed, and the timer the click swallow.
  pointer(window, 'pointerup');
  action?.destroy();
  action = undefined;
  vi.runAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('shouldCommit', () => {
  it.each([
    [30, 0, true],
    [29, 0, false],
    [5, 0.6, true],
    [80, -0.6, false],
  ])('distance %d of 100 at %d px/ms → %s', (distance, velocity, expected) => {
    expect(shouldCommit({ distance, length: 100, velocity })).toBe(expected);
  });
});

describe('drag: starting', () => {
  it('starts after 10 px and takes the slop off', () => {
    const d = attach();
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: 9 });
    expect(d.onStart).not.toHaveBeenCalled();
    pointer(node, 'pointermove', { y: 11 });
    expect(d.onStart).toHaveBeenCalledTimes(1);
    expect(d.onMove.mock.calls).toEqual([[1]]);
    pointer(node, 'pointermove', { y: 40 });
    expect(d.onStart).toHaveBeenCalledTimes(1);
    expect(d.onMove).toHaveBeenLastCalledWith(30);
    pointer(node, 'pointermove', { y: -40 });
    expect(d.onMove).toHaveBeenLastCalledWith(0);
  });

  it.each([
    ['up', { y: -40 }],
    ['right', { x: 40 }],
  ] as const)('follows its own direction: %s', (direction, to) => {
    const d = attach({ direction });
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', to);
    expect(d.onMove).toHaveBeenLastCalledWith(30);
  });

  it('decides the direction once, at the first 10 px', () => {
    const d = attach();
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { x: 12 });
    pointer(node, 'pointermove', { x: 12, y: 60 });
    expect(d.onStart).not.toHaveBeenCalled();
  });

  it('does not start against its direction, however it goes on', () => {
    const d = attach();
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: -12 });
    pointer(node, 'pointermove', { y: 60 });
    expect(d.onStart).not.toHaveBeenCalled();
  });

  it.each(['input', 'textarea', 'select', '[contenteditable]', '[data-no-drag] child'])(
    'never starts on %s',
    (kind) => {
      let target: HTMLElement;
      if (kind === 'input') {
        target = add('input');
        target.setAttribute('type', 'range');
      } else if (kind === 'textarea' || kind === 'select') {
        target = add(kind);
      } else if (kind === '[contenteditable]') {
        target = add('div');
        target.setAttribute('contenteditable', 'true');
      } else {
        const wrap = add('div');
        wrap.setAttribute('data-no-drag', '');
        target = add('span', wrap);
      }
      const d = attach();
      pointer(target, 'pointerdown');
      pointer(target, 'pointermove', { y: 60 });
      expect(d.onStart).not.toHaveBeenCalled();
    },
  );

  it('leaves the press alone when canStart says no', () => {
    const canStart = vi.fn(() => false);
    const d = attach({ canStart });
    const listen = vi.spyOn(window, 'addEventListener');
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: 60 });
    expect(canStart).toHaveBeenCalledTimes(1);
    expect(listen).not.toHaveBeenCalled();
    expect(d.onStart).not.toHaveBeenCalled();
  });

  it('ignores the right button', () => {
    const d = attach();
    pointer(node, 'pointerdown', { type: 'mouse', button: 2, buttons: 2 });
    pointer(node, 'pointermove', { type: 'mouse', y: 60, buttons: 2 });
    expect(d.onStart).not.toHaveBeenCalled();
  });
});

describe('drag: scrollers', () => {
  it('never starts from a scrolled scroller, also after it reaches the top', () => {
    const list = add('div');
    const state = scroller(list, 'y', { pos: 40, size: 500, view: 100 });
    const d = attach();
    pointer(list, 'pointerdown');
    state.pos = 0;
    pointer(list, 'pointermove', { y: 60 });
    const move = touchmove(list, 0, 60);
    expect(d.onStart).not.toHaveBeenCalled();
    expect(move.defaultPrevented).toBe(false);
  });

  it('never starts when the scroller left the top before the 10 px', () => {
    const list = add('div');
    const state = scroller(list, 'y', { pos: 0, size: 500, view: 100 });
    const d = attach();
    pointer(list, 'pointerdown');
    state.pos = 5;
    pointer(list, 'pointermove', { y: 12 });
    state.pos = 0;
    pointer(list, 'pointermove', { y: 60 });
    expect(d.onStart).not.toHaveBeenCalled();
  });

  it('starts from the top and stops native scrolling', () => {
    const list = add('div');
    scroller(list, 'y', { pos: 0, size: 500, view: 100 });
    const d = attach();
    pointer(list, 'pointerdown');
    expect(touchmove(list, 0, 2).defaultPrevented).toBe(false);
    pointer(list, 'pointermove', { y: 20 });
    expect(touchmove(list, 0, 20).defaultPrevented).toBe(true);
    expect(d.onStart).toHaveBeenCalledTimes(1);
    expect(d.onMove.mock.calls).toEqual([[10]]);
  });

  describe('before it has started', () => {
    /** Whether the browser is kept from scrolling when the finger is at (x, y). */
    const kept = (x: number, y: number, el: Element = node) => touchmove(el, x, y).defaultPrevented;

    it.each([
      ['3 px its way', 0, 3, true],
      ['less', 0, 2.9, false],
      ['mostly its way', 4, 5, true],
      ['as much sideways', 5, 5, false],
      ['sideways', 8, 2, false],
      ['the other way', 0, -8, false],
    ])('%s (%d, %d) keeps the browser from scrolling: %s', (_, x, y, expected) => {
      const d = attach();
      pointer(node, 'pointerdown');
      expect(kept(x, y)).toBe(expected);
      expect(d.onStart).not.toHaveBeenCalled();
    });

    it.each([
      ['up', 0, -5],
      ['right', 5, 0],
    ] as const)('also when it goes %s', (direction, x, y) => {
      attach({ direction });
      pointer(node, 'pointerdown');
      expect(kept(-x, -y)).toBe(false);
      expect(kept(x, y)).toBe(true);
    });

    it('not without a press: refused, dropped, or on a slider', () => {
      let may = false;
      attach({ canStart: () => may });
      expect(kept(0, 5)).toBe(false);
      pointer(node, 'pointerdown');
      expect(kept(0, 5)).toBe(false);
      may = true;
      pointer(node, 'pointerdown');
      expect(kept(12, 0)).toBe(false); // sideways: dropped
      expect(kept(0, 5)).toBe(false);
      pointer(node, 'pointerup');
      pointer(node, 'pointerdown');
      pointer(document.body, 'pointerdown', { id: 2 }); // a pinch
      expect(kept(0, 5)).toBe(false);
      pointer(node, 'pointerup');
      const slider = add('input');
      pointer(slider, 'pointerdown');
      expect(kept(0, 5, slider)).toBe(false);
    });

    it('not when a scroller has left its edge', () => {
      const list = add('div');
      const state = scroller(list, 'y', { pos: 0, size: 500, view: 100 });
      attach();
      pointer(list, 'pointerdown');
      state.pos = 2;
      expect(kept(0, 5, list)).toBe(false);
    });
  });

  it('starts from a touchmove that comes before the pointermove', () => {
    const d = attach();
    pointer(node, 'pointerdown');
    expect(touchmove(node, 0, 20).defaultPrevented).toBe(true);
    pointer(node, 'pointermove', { y: 20 });
    expect(d.onStart).toHaveBeenCalledTimes(1);
    expect(d.onMove.mock.calls).toEqual([[10]]);
  });

  it('counts the node itself as a scroller', () => {
    scroller(node, 'y', { pos: 40, size: 500, view: 100 });
    const d = attach();
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: 60 });
    expect(d.onStart).not.toHaveBeenCalled();
  });

  it.each([
    [300, false],
    [400, true],
  ])('upward, a scroller at %d of 400 → starts: %s', (pos, starts) => {
    scroller(node, 'y', { pos, size: 500, view: 100 });
    const d = attach({ direction: 'up' });
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: -60 });
    expect(d.onStart).toHaveBeenCalledTimes(starts ? 1 : 0);
  });

  it.each([
    ['x', 40, false],
    ['x', 0, true],
    ['y', 40, true],
  ] as const)('rightward, a scroller along %s at %d → starts: %s', (axis, pos, starts) => {
    scroller(node, axis, { pos, size: 500, view: 100 });
    const d = attach({ direction: 'right' });
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { x: 60 });
    expect(d.onStart).toHaveBeenCalledTimes(starts ? 1 : 0);
  });
});

describe('drag: ending', () => {
  function release(moves: [y: number, t: number][], up: [y: number, t: number]) {
    const d = attach();
    pointer(node, 'pointerdown');
    for (const [y, t] of moves) pointer(node, 'pointermove', { y, t });
    pointer(node, 'pointerup', { y: up[0], t: up[1] });
    return d;
  }

  it.each([
    ['a slow drag past 30 %', [[40, 500]], [40, 1000], true],
    ['a slow drag short of it, slop taken off', [[39, 500]], [39, 1000], false],
    ['a flick', [[30, 30]], [30, 30], true],
    ['a flick back from past 30 %', [[150, 500], [150, 900], [90, 930]], [90, 930], false],
    ['a flick after a rest', [[15, 20], [28, 500]], [28, 501], false],
  ] as [string, [number, number][], [number, number], boolean][])('%s', (_, moves, up, commit) => {
    const d = release(moves, up);
    expect(d.onEnd.mock.calls).toEqual([[commit]]);
    expect(d.onCancel).not.toHaveBeenCalled();
  });

  it('measures the velocity over the last 100 ms', () => {
    // 20 px in the last 30 ms after a long rest: 0.2 px/ms over the window, no flick.
    expect(release([[15, 10], [35, 500]], [35, 530]).onEnd.mock.calls).toEqual([[false]]);
    action!.destroy();
    // 60 px in the last 100 ms of a slow drag, and too short by distance for its length.
    const d = attach({ length: () => 1000 });
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: 20, t: 500 });
    pointer(node, 'pointermove', { y: 80, t: 600 });
    pointer(node, 'pointerup', { y: 80, t: 600 });
    expect(d.onEnd.mock.calls).toEqual([[true]]);
  });

  it('a release without a drag says nothing', () => {
    const d = release([[5, 10]], [5, 20]);
    expect(d.onStart).not.toHaveBeenCalled();
    expect(d.onEnd).not.toHaveBeenCalled();
    expect(d.onCancel).not.toHaveBeenCalled();
  });

  it.each(['a second pointer', 'pointercancel', 'a released mouse button'])('%s cancels once', (how) => {
    const d = attach();
    const type = how === 'a released mouse button' ? 'mouse' : 'touch';
    pointer(node, 'pointerdown', { type });
    pointer(node, 'pointermove', { type, y: 40 });
    if (how === 'a second pointer') pointer(node, 'pointerdown', { id: 2 });
    else if (how === 'pointercancel') pointer(node, 'pointercancel');
    else pointer(window, 'pointermove', { type, y: 50, buttons: 0 });
    pointer(node, 'pointermove', { type, y: 60 });
    pointer(node, 'pointermove', { id: 2, y: 90 });
    pointer(node, 'pointerup', { type, y: 90 });
    expect(d.onCancel).toHaveBeenCalledTimes(1);
    expect(d.onEnd).not.toHaveBeenCalled();
    expect(d.onStart).toHaveBeenCalledTimes(1);
  });

  it('a second pointer drops an undecided press', () => {
    const d = attach();
    pointer(node, 'pointerdown');
    pointer(document.body, 'pointerdown', { id: 2 });
    pointer(node, 'pointermove', { y: 60 });
    expect(d.onStart).not.toHaveBeenCalled();
    expect(d.onCancel).not.toHaveBeenCalled();
  });

  it('a press whose release got lost does not eat the next one', () => {
    const d = attach();
    pointer(node, 'pointerdown', { type: 'mouse' });
    pointer(node, 'pointerdown', { type: 'mouse' });
    pointer(node, 'pointermove', { type: 'mouse', y: 40 });
    expect(d.onStart).toHaveBeenCalledTimes(1);
  });

  it('goes on outside the node, with the pointer captured only from the start', () => {
    const capture = vi.fn();
    node.setPointerCapture = capture;
    const d = attach();
    pointer(node, 'pointerdown', { id: 7 });
    expect(capture).not.toHaveBeenCalled();
    node.setAttribute('inert', '');
    pointer(document.body, 'pointermove', { id: 7, y: 40 });
    expect(capture).toHaveBeenCalledWith(7);
    pointer(document.body, 'pointermove', { id: 7, y: 80 });
    expect(d.onMove).toHaveBeenLastCalledWith(70);
    pointer(document.body, 'pointerup', { id: 7, y: 80, t: 1000 });
    expect(d.onEnd.mock.calls).toEqual([[true]]);
  });

  it('uses the callbacks given to update during a drag', () => {
    const d = attach();
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: 40 });
    const next = callbacks();
    action!.update({ ...d.options, ...next });
    pointer(node, 'pointermove', { y: 60 });
    pointer(node, 'pointerup', { y: 60, t: 1000 });
    expect(next.onMove).toHaveBeenCalledWith(50);
    expect(next.onEnd).toHaveBeenCalledWith(true);
    expect(d.onEnd).not.toHaveBeenCalled();
  });

  it('destroy() during a drag cancels and leaves nothing on window', () => {
    const live = new Map<string, number>();
    const count = (name: string, by: number) => live.set(name, (live.get(name) ?? 0) + by);
    vi.spyOn(window, 'addEventListener').mockImplementation((name) => void count(name, 1));
    vi.spyOn(window, 'removeEventListener').mockImplementation((name) => void count(name, -1));
    const d = attach();
    pointer(node, 'pointerdown');
    touchmove(node, 0, 40);
    expect([...live.values()].some((n) => n > 0)).toBe(true);
    action!.destroy();
    expect(d.onCancel).toHaveBeenCalledTimes(1);
    expect([...live.values()].every((n) => n === 0)).toBe(true);
    expect(touchmove(node, 0, 60).defaultPrevented).toBe(false);
    expect(document.documentElement.style.getPropertyValue('user-select')).toBe('');
  });
});

describe('drag: the click and the selection', () => {
  function dragButton(button: Element, at: At = { type: 'mouse' }) {
    pointer(button, 'pointerdown', at);
    pointer(button, 'pointermove', { ...at, y: 40 });
    pointer(button, 'pointerup', { ...at, y: 40, t: 1000 });
  }

  function setup() {
    const button = add('button');
    const clicked = vi.fn();
    button.addEventListener('click', clicked);
    const d = attach();
    return { button, clicked, ...d };
  }

  it('swallows the click of the drag, once', () => {
    const { button, clicked, onStart } = setup();
    dragButton(button);
    expect(onStart).toHaveBeenCalledTimes(1);
    click(button);
    expect(clicked).not.toHaveBeenCalled();
    click(button);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('lets the next plain click through when the drag had none', () => {
    const { button, clicked } = setup();
    dragButton(button, { type: 'touch' });
    pointer(button, 'pointerdown');
    pointer(button, 'pointerup');
    click(button);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('stops waiting for the click after a moment', () => {
    const { button, clicked } = setup();
    dragButton(button);
    vi.advanceTimersByTime(100);
    click(button);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('still swallows it when onEnd destroys the drag', () => {
    const button = add('button');
    const clicked = vi.fn();
    button.addEventListener('click', clicked);
    attach({ onEnd: () => action!.destroy() });
    dragButton(button);
    click(button);
    expect(clicked).not.toHaveBeenCalled();
  });

  it('selects no text and drags no image while dragging', () => {
    attach();
    const root = document.documentElement;
    const text = add('p');
    text.textContent = 'words';
    const native = () => {
      const e = new Event('dragstart', { bubbles: true, cancelable: true });
      text.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(native()).toBe(false);
    pointer(text, 'pointerdown', { type: 'mouse' });
    expect(native()).toBe(true);
    window.getSelection()!.selectAllChildren(text);
    expect(root.style.getPropertyValue('user-select')).toBe('');
    pointer(text, 'pointermove', { type: 'mouse', y: 40 });
    expect(window.getSelection()!.toString()).toBe('');
    expect(root.style.getPropertyValue('user-select')).toBe('none');
    pointer(text, 'pointerup', { type: 'mouse', y: 40 });
    expect(root.style.getPropertyValue('user-select')).toBe('');
    expect(native()).toBe(false);
  });

  it('keeps the selection of a press that is no drag', () => {
    attach();
    const text = add('p');
    text.textContent = 'words';
    pointer(text, 'pointerdown', { type: 'mouse' });
    window.getSelection()!.selectAllChildren(text);
    pointer(text, 'pointermove', { type: 'mouse', x: 40 });
    expect(window.getSelection()!.toString()).toBe('words');
    expect(document.documentElement.style.getPropertyValue('user-select')).toBe('');
  });
});

describe('drag: nested nodes', () => {
  function nested() {
    const inner = add('div');
    const outer = attach();
    const cb = callbacks();
    const second = drag(inner, { direction: 'down', length: () => 100, ...cb });
    return { inner, outer, cb, second };
  }

  it.each(['pointermove', 'touchmove'])('only the inner one starts, decided by %s', (first) => {
    const { inner, outer, cb, second } = nested();
    const root = document.documentElement;
    pointer(inner, 'pointerdown');
    if (first === 'touchmove') expect(touchmove(inner, 0, 40).defaultPrevented).toBe(true);
    pointer(inner, 'pointermove', { y: 40 });
    pointer(inner, 'pointerup', { y: 40, t: 1000 });
    expect(cb.onStart).toHaveBeenCalledTimes(1);
    expect(cb.onEnd).toHaveBeenCalledTimes(1);
    expect(outer.onStart).not.toHaveBeenCalled();
    expect(outer.onEnd).not.toHaveBeenCalled();
    expect(outer.onCancel).not.toHaveBeenCalled();
    expect(root.style.getPropertyValue('user-select')).toBe('');
    // Then the outer one drags by itself.
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: 40 });
    expect(outer.onStart).toHaveBeenCalledTimes(1);
    expect(cb.onStart).toHaveBeenCalledTimes(1);
    second.destroy();
  });

  it.each(['a cancel', 'destroy'])('the claim ends with %s', (how) => {
    const { inner, outer, second } = nested();
    pointer(inner, 'pointerdown');
    pointer(inner, 'pointermove', { y: 40 });
    if (how === 'destroy') second.destroy();
    else pointer(inner, 'pointercancel');
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: 40 });
    expect(outer.onStart).toHaveBeenCalledTimes(1);
    second.destroy();
  });
});

describe('drag: velocity between samples', () => {
  it.each([
    // Steady 0.4 px/ms with events 90 ms apart is no flick.
    ['a steady slow drag', [[36, 90], [72, 180]], false],
    ['a steady fast drag', [[54, 90], [108, 180]], true],
    ['a flick after a long rest', [[15, 20], [45, 530]], false],
    ['a flick after a rest, in two moves', [[15, 500], [75, 530]], true],
    ['a rest after a flick', [[90, 30], [90, 500]], false],
  ] as [string, [number, number][], boolean][])('%s', (_, moves, commit) => {
    // Too long a way to finish by distance.
    const d = attach({ length: () => 1000 });
    pointer(node, 'pointerdown');
    for (const [y, t] of moves) pointer(node, 'pointermove', { y, t });
    const [y, t] = moves[moves.length - 1]!;
    pointer(node, 'pointerup', { y, t });
    expect(d.onEnd.mock.calls).toEqual([[commit]]);
  });
});

describe('drag: the release after a second pointer cancelled', () => {
  function cancelled() {
    const button = add('button');
    const clicked = vi.fn();
    button.addEventListener('click', clicked);
    attach();
    const live = new Set<unknown>();
    const real = { add: window.addEventListener, remove: window.removeEventListener };
    vi.spyOn(window, 'addEventListener').mockImplementation((...args) => {
      live.add(args[1]);
      real.add.apply(window, args);
    });
    vi.spyOn(window, 'removeEventListener').mockImplementation((...args) => {
      live.delete(args[1]);
      real.remove.apply(window, args);
    });
    pointer(button, 'pointerdown', { type: 'mouse' });
    pointer(button, 'pointermove', { type: 'mouse', y: 40 });
    pointer(document.body, 'pointerdown', { id: 2 });
    pointer(document.body, 'pointerup', { id: 2 });
    return { button, clicked, live };
  }

  it('swallows the click of the first, however late, and stops listening', () => {
    const { button, clicked, live } = cancelled();
    vi.advanceTimersByTime(1000);
    pointer(button, 'pointerup', { type: 'mouse', y: 40 });
    click(button);
    expect(clicked).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(live.size).toBe(0);
    click(button);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it.each(['pointercancel', 'a move with no button', 'a new press of it'])(
    'gives up on %s',
    (how) => {
      const { button, clicked, live } = cancelled();
      if (how === 'pointercancel') pointer(button, 'pointercancel', { type: 'mouse' });
      else if (how === 'a move with no button') pointer(button, 'pointermove', { type: 'mouse', buttons: 0 });
      else {
        pointer(document.body, 'pointerdown', { type: 'mouse' });
        pointer(document.body, 'pointerup', { type: 'mouse' });
      }
      expect(live.size).toBe(0);
      click(button);
      expect(clicked).toHaveBeenCalledTimes(1);
    },
  );
});

describe('drag: a second finger and another node', () => {
  it.each(['the node around it', 'a node beside it'])('starts nothing on %s', (where) => {
    const dragged = add('div');
    // The shared node is the outer one; beside it, its own element takes the second finger.
    const other = where === 'a node beside it' ? add('div') : node;
    const d = callbacks();
    const o = callbacks();
    const length = () => 100;
    const first = drag(dragged, { direction: 'down', length, ...d });
    const second = drag(other, { direction: 'down', length, ...o });
    pointer(dragged, 'pointerdown');
    pointer(dragged, 'pointermove', { y: 40 });
    pointer(other, 'pointerdown', { id: 2 });
    pointer(other, 'pointermove', { id: 2, y: 60 });
    expect(d.onCancel).toHaveBeenCalledTimes(1);
    expect(o.onStart).not.toHaveBeenCalled();
    pointer(other, 'pointerup', { id: 2 });
    pointer(dragged, 'pointerup');
    pointer(other, 'pointerdown', { id: 3 });
    pointer(other, 'pointermove', { id: 3, y: 60 });
    expect(o.onStart).toHaveBeenCalledTimes(1);
    pointer(other, 'pointerup', { id: 3 });
    first.destroy();
    second.destroy();
  });
});

describe('draggable: the same for {@attach}', () => {
  it('asks for its options as they are needed, and never while attaching', () => {
    let direction: DragOptions['direction'] = 'down';
    let cb = callbacks();
    let may = false;
    const options = vi.fn((): DragOptions => ({ direction, canStart: () => may, length: () => 100, ...cb }));
    const detach = draggable(options)(node);
    expect(options).not.toHaveBeenCalled(); // or a change would attach it anew, in mid-drag
    pointer(node, 'pointerdown');
    pointer(node, 'pointermove', { y: 40 });
    expect(cb.onStart).not.toHaveBeenCalled();
    pointer(node, 'pointerup', { y: 40 });

    may = true;
    direction = 'up';
    pointer(node, 'pointerdown', { y: 100 });
    pointer(node, 'pointermove', { y: 80 });
    expect(cb.onMove).toHaveBeenLastCalledWith(10);
    const first = cb;
    cb = callbacks();
    pointer(node, 'pointermove', { y: 60 });
    expect(cb.onMove).toHaveBeenLastCalledWith(30);
    expect(first.onMove).toHaveBeenCalledTimes(1);
    detach();
    expect(cb.onCancel).toHaveBeenCalledTimes(1);
    pointer(node, 'pointerdown', { y: 100 });
    pointer(node, 'pointermove', { y: 50 });
    expect(cb.onStart).not.toHaveBeenCalled();
  });
});
