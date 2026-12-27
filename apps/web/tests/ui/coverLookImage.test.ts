// @vitest-environment jsdom
/** Plan 4.1 Task 5: what `coverLook` makes of images it can't read, or shouldn't. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { coverLook } from '../../src/ui/coverLook';

const FILE = new Blob(['x'], { type: 'image/png' });
const UNKNOWN = ['transparent', 'transparent'];
const RED = new Uint8ClampedArray(32 * 32 * 4).map((_, i) => (i % 4 === 0 || i % 4 === 3 ? 255 : 0));

/** The size the browser reads from the file; null when it is no image. */
let size: { width: number; height: number } | null;
const close = vi.fn();
const decode = vi.fn(async (_image: Blob, _options: ImageBitmapOptions) => ({ close }));
const revoke = vi.fn();
const context = vi.fn((): unknown => ({
  drawImage: () => {},
  getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: RED }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  size = { width: 400, height: 600 };
  vi.stubGlobal('createImageBitmap', decode);
  vi.stubGlobal(
    'Image',
    class {
      onload = (): void => {};
      onerror = (): void => {};
      naturalWidth = size?.width ?? 0;
      naturalHeight = size?.height ?? 0;
      set src(_: string) {
        queueMicrotask(() => (size ? this.onload() : this.onerror()));
      }
    },
  );
  Object.assign(URL, { createObjectURL: () => 'blob:look', revokeObjectURL: revoke });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(context as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('decodes a cover small, and lets go of it', async () => {
  expect(await coverLook(FILE)).toEqual({ ratio: 400 / 600, sides: ['#ff0000', '#ff0000'] });
  expect(decode.mock.calls[0]![1]).toMatchObject({ resizeWidth: 21, resizeHeight: 32 });
  expect(close).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledWith('blob:look');
});

it('never decodes an image of more than 25 megapixels: only its shape is told', async () => {
  size = { width: 5000, height: 5001 };
  expect(await coverLook(FILE)).toEqual({ ratio: 5000 / 5001, sides: UNKNOWN });
  expect(decode).not.toHaveBeenCalled();
  size = { width: 5000, height: 5000 };
  await coverLook(FILE);
  expect(decode).toHaveBeenCalledOnce();
});

it('without pixels, only the shape is told', async () => {
  decode.mockRejectedValueOnce(new Error('no'));
  expect(await coverLook(FILE)).toEqual({ ratio: 400 / 600, sides: UNKNOWN });
  context.mockReturnValueOnce(null);
  expect(await coverLook(FILE)).toEqual({ ratio: 400 / 600, sides: UNKNOWN });
});

it('without a size there is no look, and nothing is decoded', async () => {
  size = { width: 0, height: 0 };
  expect(await coverLook(FILE)).toBeNull();
  expect(decode).not.toHaveBeenCalled();
});

it('what is no image has no look, and its address is let go of', async () => {
  size = null;
  expect(await coverLook(FILE)).toBeNull();
  expect(decode).not.toHaveBeenCalled();
  expect(revoke).toHaveBeenCalledWith('blob:look');
});
