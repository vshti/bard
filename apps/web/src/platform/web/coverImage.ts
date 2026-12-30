/**
 * Plan 1.6 Task 4: makes a book cover of an image the user chose: a JPEG of at
 * most 1000 px, small enough to keep in Drive. In a browser only.
 */
import type { CoverImage, PictureSize } from '../../core/sync/editStore';

const LONG_SIDE = 1000;
const QUALITY = 0.85;

interface Decoded {
  image: CanvasImageSource;
  width: number;
  height: number;
  release(): void;
}

async function throughBitmap(file: Blob): Promise<Decoded> {
  // Turned as its EXIF says, like <img> does by itself.
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  return { image, width: image.width, height: image.height, release: () => image.close() };
}

/** Opens what `createImageBitmap` can't, such as SVG, and works in browsers without it. */
async function throughImg(file: Blob): Promise<Decoded> {
  const url = URL.createObjectURL(file);
  const release = (): void => URL.revokeObjectURL(url);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('not an image'));
      image.src = url;
    });
  } catch (err) {
    release();
    throw err;
  }
  return { image, width: image.naturalWidth, height: image.naturalHeight, release };
}

/** Rejects when the browser can't open the image. One dot is no picture: some sites send that when they have none. */
export async function prepareCover(file: Blob, { longSide, quality }: PictureSize = { longSide: LONG_SIDE, quality: QUALITY }): Promise<CoverImage> {
  const from = await throughBitmap(file).catch(() => throughImg(file));
  try {
    if (from.width * from.height <= 1) throw new Error('no picture in it');
    const scale = Math.min(1, longSide / Math.max(from.width, from.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(from.width * scale));
    canvas.height = Math.max(1, Math.round(from.height * scale));
    const g = canvas.getContext('2d');
    if (!g) throw new Error('no canvas');
    g.fillStyle = '#fff'; // JPEG has no transparency: see-through parts would turn black
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(from.image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (jpeg?.type !== 'image/jpeg') throw new Error('no JPEG');
    return { mime: 'image/jpeg', data: new Uint8Array(await jpeg.arrayBuffer()) };
  } finally {
    from.release();
  }
}
