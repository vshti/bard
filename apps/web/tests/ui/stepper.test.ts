// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Stepper from '../../src/ui/reader/look/Stepper.svelte';
import { LIMITS, type NumberKey } from '../../src/ui/reader/look';

const key = Object.keys(LIMITS)[0] as NumberKey;
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it.each(['touch', 'mouse'])('the click that ends a hold is not one more step: %s', async (kind) => {
  const onChange = vi.fn();
  render(Stepper, { name: 'Size', key, value: LIMITS[key].from, onChange });
  const more = screen.getAllByRole('button').at(-1)!;
  await fireEvent.pointerDown(more, { button: 0 });
  vi.advanceTimersByTime(420);
  await fireEvent.pointerUp(more);
  if (kind === 'touch') await fireEvent.pointerLeave(more);
  const held = onChange.mock.calls.length;
  expect(held).toBeGreaterThan(0);
  await fireEvent.click(more, { detail: 1 });
  expect(onChange).toHaveBeenCalledTimes(held);
  // The keyboard's own click counts, also after a finger that left the button.
  await fireEvent.click(more, { detail: 0 });
  expect(onChange).toHaveBeenCalledTimes(held + 1);
});
