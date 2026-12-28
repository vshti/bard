/** Plan 4.2 Task 6: two fingers, the wheel, a double tap and a drag make something larger, up to a limit, and move it. */
export interface Zoomed {
  scale: number;
  x: number;
  y: number;
}

const DOUBLE_MS = 300;
const DOUBLE_SCALE = 3;

export function zoomable(most: number, change: (z: Zoomed) => void): (node: HTMLElement) => () => void {
  return (node) => {
    let at: Zoomed = { scale: 1, x: 0, y: 0 };
    const fingers = new Map<number, { x: number; y: number }>();
    let lastTap = { t: -Infinity, x: 0, y: 0 };
    let moved = 0;

    /** Never moved out of sight. `x` and `y` are how far its middle is from the middle. */
    const set = (scale: number, x: number, y: number): void => {
      const s = Math.min(most, Math.max(1, scale));
      const room = { x: (node.clientWidth * (s - 1)) / 2, y: (node.clientHeight * (s - 1)) / 2 };
      at = { scale: s, x: Math.min(room.x, Math.max(-room.x, x)), y: Math.min(room.y, Math.max(-room.y, y)) };
      change(at);
    };
    /** Larger or smaller, while the point under the finger stays there. */
    const zoomAt = (scale: number, clientX: number, clientY: number): void => {
      const box = node.getBoundingClientRect();
      const px = clientX - box.left - box.width / 2;
      const py = clientY - box.top - box.height / 2;
      const s = Math.min(most, Math.max(1, scale));
      const k = s / at.scale;
      set(s, px - (px - at.x) * k, py - (py - at.y) * k);
    };
    const spread = (): { d: number; x: number; y: number } => {
      const [a, b] = [...fingers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };

    const down = (e: PointerEvent): void => {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      node.setPointerCapture?.(e.pointerId);
      if (fingers.size === 1) moved = 0;
    };
    const move = (e: PointerEvent): void => {
      const from = fingers.get(e.pointerId);
      if (!from) return;
      const before = fingers.size === 2 ? spread() : null;
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved += Math.hypot(e.clientX - from.x, e.clientY - from.y);
      if (before) {
        const now = spread();
        zoomAt((at.scale * now.d) / (before.d || 1), now.x, now.y);
        set(at.scale, at.x + now.x - before.x, at.y + now.y - before.y);
      } else if (fingers.size === 1 && at.scale > 1) set(at.scale, at.x + e.clientX - from.x, at.y + e.clientY - from.y);
    };
    const up = (e: PointerEvent): void => {
      const single = fingers.size === 1;
      fingers.delete(e.pointerId);
      if (e.type !== 'pointerup' || !single || moved > 10) return;
      if (e.timeStamp - lastTap.t < DOUBLE_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        zoomAt(at.scale > 1 ? 1 : DOUBLE_SCALE, e.clientX, e.clientY);
        lastTap = { t: -Infinity, x: 0, y: 0 };
      } else lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    };
    const wheel = (e: WheelEvent): void => {
      e.preventDefault();
      zoomAt(at.scale * Math.exp(-e.deltaY / 300), e.clientX, e.clientY);
    };
    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
    node.addEventListener('wheel', wheel, { passive: false });
    return () => {
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', up);
      node.removeEventListener('wheel', wheel);
    };
  };
}
