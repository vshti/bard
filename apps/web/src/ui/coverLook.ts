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

/** A book's cover, until it is known better. */
const TALL = 2 / 3;
/** A narrower cover has bars again: what stands on it needs some room. */
const NARROWEST = 0.5;

/** Width / height of a cover that has its own shape: as high as a square one and narrower. A wide one stands in a square. */
export function ownShape(look: CoverLook | null | undefined, ebook = false): number {
  if (!look) return ebook ? TALL : 1;
  return isWide(look.ratio) ? 1 : Math.max(look.ratio, NARROWEST);
}

const SMALL = 32;
/** Decoded, this many take 100 MB. */
const MOST_PIXELS = 25_000_000;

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

/** The mean colours of the edges need few pixels. Throws when the browser can't decode the image. */
async function smallPixels(image: Blob, size: { width: number; height: number }): Promise<Pixels> {
  const scale = Math.min(1, SMALL / Math.max(size.width, size.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(size.width * scale));
  canvas.height = Math.max(1, Math.round(size.height * scale));
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('no canvas');
  const bitmap = await createImageBitmap(image, {
    resizeWidth: canvas.width,
    resizeHeight: canvas.height,
    resizeQuality: 'medium',
  });
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  return g.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * The result of decoding is at most 32 px high, but on the way the browser
 * holds the whole image, so a very large one is not decoded. Without pixels
 * the sides are see-through; without a size there is no look. Never rejects.
 */
export async function coverLook(image: Blob): Promise<CoverLook | null> {
  if (typeof createImageBitmap !== 'function') return null;
  const size = await sizeOf(image).catch(() => null);
  if (!size?.width || !size.height) return null;
  const shapeOnly: CoverLook = { ratio: size.width / size.height, sides: ['transparent', 'transparent'] };
  if (size.width * size.height > MOST_PIXELS) return shapeOnly;
  return smallPixels(image, size).then(
    (small) => lookOf(size, small),
    () => shapeOnly,
  );
}

/** For a lock screen, as large as phones show it. */
const SQUARE = 720;

/** Plan 4.3 Task 8: a cover of another shape in the middle of a square, with its own colours beside it. Null when it is square already. */
export async function squareCover(image: Blob): Promise<Blob | null> {
  const look = await coverLook(image);
  if (!look || Math.abs(look.ratio - 1) <= SAME_SHAPE) return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SQUARE;
  const g = canvas.getContext('2d');
  if (!g) return null;
  const [w, h] = look.ratio > 1 ? [SQUARE, SQUARE / look.ratio] : [SQUARE * look.ratio, SQUARE];
  const [x, y] = [(SQUARE - w) / 2, (SQUARE - h) / 2];
  const isTall = x > 0;
  look.sides.forEach((colour, i) => {
    g.fillStyle = colour === 'transparent' ? '#14121f' : colour;
    if (isTall) g.fillRect(i ? SQUARE / 2 : 0, 0, SQUARE / 2, SQUARE);
    else g.fillRect(0, i ? SQUARE / 2 : 0, SQUARE, SQUARE / 2);
  });
  const bitmap = await createImageBitmap(image, { resizeWidth: Math.round(w), resizeHeight: Math.round(h), resizeQuality: 'high' });
  g.drawImage(bitmap, x, y, w, h);
  bitmap.close();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
}
