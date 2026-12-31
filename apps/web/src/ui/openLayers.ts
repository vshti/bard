/** Plan 3.1 Task 11: what lies open over the screen, the last one on top, so that Android's Back finds it. */
interface Layer {
  close: () => void;
  isOverlay: boolean;
}
const layers: Layer[] = [];

/**
 * `close` is what the layer's own close button does; it may refuse. Call what this returns once the layer is gone.
 * `isOverlay`: a sheet or menu over the rest, not a step within one.
 */
export function openLayer(close: () => void, isOverlay = false): () => void {
  const layer = { close, isOverlay };
  layers.push(layer);
  return () => {
    const i = layers.indexOf(layer);
    if (i >= 0) layers.splice(i, 1);
  };
}

/** False when nothing is open. */
export function closeTopLayer(): boolean {
  const top = layers.at(-1);
  top?.close();
  return top !== undefined;
}

/** Of the sheets and menus: a menu can stand over a sheet, and only the one on top gets the keys. */
export function isTopOverlay(close: () => void): boolean {
  return layers.filter((l) => l.isOverlay).at(-1)?.close === close;
}

export function isTopLayer(close: () => void): boolean {
  return layers.at(-1)?.close === close;
}
