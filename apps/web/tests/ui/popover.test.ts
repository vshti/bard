/**
 * Plan 1.3 Task 2: popover placement maths (pure logic, no DOM).
 */
import { describe, expect, it } from 'vitest';
import { placePopover, type DOMRectLike } from '../../src/ui/popover';

function anchor(overrides: Partial<DOMRectLike> = {}): DOMRectLike {
  return { top: 100, left: 200, right: 260, bottom: 130, width: 60, height: 30, ...overrides };
}

const viewport = { width: 1280, height: 800 };
const size = { width: 200, height: 150 };

describe('placePopover', () => {
  it('opens below when there is room', () => {
    const a = anchor({ top: 100, bottom: 130 });
    const result = placePopover(a, size, viewport);
    expect(result.top).toBe(136); // anchor.bottom + gap (6)
    expect(result.side).toBe('below');
  });

  it('flips above near the bottom', () => {
    // Anchor near the bottom: below would overflow.
    const a = anchor({ top: 700, bottom: 730 });
    const result = placePopover(a, size, viewport);
    expect(result.top).toBe(700 - 6 - 150); // anchor.top - gap - height
    expect(result.side).toBe('above');
  });

  it('clamps inside the right edge', () => {
    // Anchor at the very right edge of the viewport.
    const a = anchor({ left: 1276, right: 1280, top: 100, bottom: 130 });
    const result = placePopover(a, size, viewport);
    expect(result.left + size.width).toBeLessThanOrEqual(viewport.width - 8);
  });

  it('aligns to the anchor\'s right edge in the right half', () => {
    // Anchor in the right half of the viewport.
    const a = anchor({ left: 700, right: 760, top: 100, bottom: 130 });
    const result = placePopover(a, size, viewport);
    // Should align to anchor.right (760), then clamp if needed.
    expect(result.left).toBe(760 - size.width); // right-aligned
  });

  it('aligns to the anchor\'s left edge in the left half', () => {
    // Anchor in the left half of the viewport.
    const a = anchor({ left: 200, right: 260, top: 100, bottom: 130 });
    const result = placePopover(a, size, viewport);
    expect(result.left).toBe(200); // left-aligned
  });

  it('clamps to margin when neither side fits', () => {
    // Anchor in the middle with a very tall popover and small viewport.
    const vp = { width: 400, height: 300 };
    const sz = { width: 100, height: 250 };
    const a = anchor({ top: 140, bottom: 170 });
    const result = placePopover(a, sz, vp);
    // Neither below (170+6+250=426 > 300) nor above (140-6-250=-116 < 8) fits.
    // Over the anchor then, all of it in the window: 300 - 8 - 250 at the lowest.
    expect(result.left).toBeGreaterThanOrEqual(8);
    expect(result.top).toBe(8);
    expect(placePopover(anchor({ top: 100, bottom: 130 }), sz, vp).top).toBe(42);
  });

  it('respects custom gap and margin', () => {
    const a = anchor({ top: 100, bottom: 130 });
    const result = placePopover(a, size, viewport, 10, 20);
    expect(result.top).toBe(140); // anchor.bottom + gap (10)
  });
});