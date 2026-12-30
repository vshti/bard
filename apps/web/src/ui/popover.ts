/**
 * Plan 1.3 Task 2: popover placement maths (pure logic, no DOM).
 */

export type DOMRectLike = { top: number; left: number; right: number; bottom: number; width: number; height: number };

export function placePopover(
  anchor: DOMRectLike,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 6,
  margin = 8,
): { top: number; left: number; side: 'below' | 'above' } {
  // Vertical: below when it fits, otherwise above. If neither fits, it lies
  // over the anchor, inside the window.
  const belowTop = anchor.bottom + gap;
  const aboveTop = anchor.top - gap - size.height;
  const belowFits = belowTop + size.height <= viewport.height - margin;
  const aboveFits = aboveTop >= margin;

  let top: number;
  let side: 'below' | 'above';
  if (belowFits) {
    top = belowTop;
    side = 'below';
  } else if (aboveFits) {
    top = aboveTop;
    side = 'above';
  } else {
    // Neither fits: it stays in the window, over the anchor, on the side with more room.
    const below = viewport.height - anchor.bottom >= anchor.top;
    top = below ? Math.max(margin, viewport.height - margin - size.height) : margin;
    side = below ? 'below' : 'above';
  }

  // Horizontal: align to anchor's right edge when in the right half, else left.
  const anchorCenterX = anchor.left + anchor.width / 2;
  const inRightHalf = anchorCenterX >= viewport.width / 2;
  let left = inRightHalf ? anchor.right - size.width : anchor.left;

  // Clamp into [margin, viewport.width - margin - size.width].
  left = Math.max(margin, Math.min(left, viewport.width - margin - size.width));

  return { top, left, side };
}