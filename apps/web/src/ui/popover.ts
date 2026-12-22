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
  // Vertical: below when it fits, otherwise above. If neither fits, take the
  // side with more room and clamp to margin.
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
    // Neither fits: take the side with more room.
    const belowRoom = viewport.height - margin - belowTop;
    const aboveRoom = aboveTop - margin;
    if (belowRoom >= aboveRoom) {
      top = Math.max(margin, belowTop);
      side = 'below';
    } else {
      top = Math.min(viewport.height - margin - size.height, aboveTop);
      side = 'above';
    }
  }

  // Horizontal: align to anchor's right edge when in the right half, else left.
  const anchorCenterX = anchor.left + anchor.width / 2;
  const inRightHalf = anchorCenterX >= viewport.width / 2;
  let left = inRightHalf ? anchor.right - size.width : anchor.left;

  // Clamp into [margin, viewport.width - margin - size.width].
  left = Math.max(margin, Math.min(left, viewport.width - margin - size.width));

  return { top, left, side };
}