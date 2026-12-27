/**
 * Plan 4.1 Task 5: the shape of a cover and the colours of its edges, so that
 * one of another shape than its frame can stand in it whole, with its own
 * colours in the rest.
 */
export interface CoverLook {
  /** Width / height of the image. */
  ratio: number;
  /** Edge colours: left and right, or top and bottom when it is wide or square. */
  sides: [string, string];
}

/** This much apart, two shapes count as the same. */
export const SAME_SHAPE = 0.03;

/** Whether the look has the colours of top and bottom. A square cover fills a square frame, and is only wide in a tall one. */
export const isWide = (ratio: number): boolean => ratio >= 1 - SAME_SHAPE;

const SMALL = 32;

type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>;

/** The mean colour of `count` pixels, `step` apart. */
function mean({ data }: Pixels, first: number, step: number, count: number): string {
  let [r, g, b, a] = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    const at = (first + i * step) * 4;
    const alpha = data[at + 3]!;
    r += data[at]! * alpha;
    g += data[at + 1]! * alpha;
    b += data[at + 2]! * alpha;
    a += alpha;
  }
  if (a === 0) return 'transparent';
  return `#${[r, g, b].map((v) => Math.round(v / a).toString(16).padStart(2, '0')).join('')}`;
}

/** `small`: the image's pixels, scaled down. */
export function lookOf(image: { width: number; height: number }, small: Pixels): CoverLook {
  const ratio = image.width / image.height;
  const { width: w, height: h } = small;
  return {
    ratio,
    sides: isWide(ratio) ? [mean(small, 0, 1, w), mean(small, (h - 1) * w, 1, w)] : [mean(small, 0, w, h), mean(small, w - 1, w, h)],
  };
}

/** The image's own size: the browser reads it without decoding the pixels. */
async function sizeOf(image: Blob): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(image);
  try {
    const img = new Image();
    await new Promise<unknown>((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = url;
    });
    return { width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Decoded at most 32 px high. Null when the browser can't tell; never rejects, as the cover shows without it. */
export async function coverLook(image: Blob): Promise<CoverLook | null> {
  try {
    if (typeof createImageBitmap !== 'function') return null;
    const size = await sizeOf(image);
    if (!size.width || !size.height) return null;
    const scale = Math.min(1, SMALL / Math.max(size.width, size.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(size.width * scale));
    canvas.height = Math.max(1, Math.round(size.height * scale));
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    const bitmap = await createImageBitmap(image, {
      resizeWidth: canvas.width,
      resizeHeight: canvas.height,
      resizeQuality: 'medium',
    });
    g.drawImage(bitmap, 0, 0);
    bitmap.close();
    return lookOf(size, g.getImageData(0, 0, canvas.width, canvas.height));
  } catch {
    return null;
  }
}
