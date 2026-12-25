// @vitest-environment jsdom
/** Plan 3.1 Task 11: Android's keyboard makes the page lower, and the bars rise over the field. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keepFieldInView } from '../../src/ui/keyboard';

const seen = vi.fn();
let stop: () => void;
function resize(height: number, width = 411): void {
  Object.assign(window, { innerHeight: height, innerWidth: width });
  window.dispatchEvent(new Event('resize'));
}
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => (cb(), 0));
  Element.prototype.scrollIntoView = seen;
  document.body.innerHTML = '<input id="name"><input id="tick" type="checkbox"><button>b</button>';
  Object.assign(window, { innerHeight: 840, innerWidth: 411 });
  stop = keepFieldInView();
});
afterEach(() => {
  stop();
  seen.mockReset();
  vi.unstubAllGlobals();
});

it('brings the field to the middle when the keyboard comes', () => {
  document.getElementById('name')!.focus();
  resize(527);
  expect(seen.mock.calls).toEqual([[{ block: 'center' }]]);
  expect(seen.mock.contexts[0]).toBe(document.getElementById('name'));
});

it('does so again when Android says it twice: the page has its new height only the second time', () => {
  document.getElementById('name')!.focus();
  resize(527);
  resize(527);
  expect(seen).toHaveBeenCalledTimes(2);
});

it('does nothing when it goes, when the phone is turned, or without a field', () => {
  document.getElementById('name')!.focus();
  resize(527);
  seen.mockReset();
  resize(840);
  resize(411, 840);
  document.getElementById('tick')!.focus();
  resize(300, 840);
  resize(840);
  document.querySelector('button')!.focus();
  resize(527);
  expect(seen).not.toHaveBeenCalled();
});
