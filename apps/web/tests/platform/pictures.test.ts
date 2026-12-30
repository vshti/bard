/** Plan 5, part 2: a picture through the phone's own network code. */
import { expect, test, vi } from 'vitest';
import { fetchCover } from '../../src/core/covers/openLibrary';
import { nativePicture } from '../../src/platform/capacitor/pictures';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../src/platform/capacitor/bridge', () => ({ getPicture: get }));

const cover = { id: -1, title: 'T', thumbUrl: '', imageUrl: 'https://assets.hardcover.app/a.png' };
const answer = (status: number, type: string, data: unknown): void =>
  void get.mockResolvedValue({ status, headers: { 'Content-Type': type }, data });

test('is what the site sent', async () => {
  answer(200, 'image/png', 'AQID\nBA==');
  const picture = await fetchCover(cover, nativePicture);
  expect(picture.type).toBe('image/png');
  expect([...new Uint8Array(await picture.arrayBuffer())]).toEqual([1, 2, 3, 4]);
});

test('or none', async () => {
  answer(404, 'text/html', '');
  await expect(fetchCover(cover, nativePicture)).rejects.toMatchObject({ name: 'NoPictureError' });
  answer(200, 'text/html', 'AQ==');
  await expect(fetchCover(cover, nativePicture)).rejects.toMatchObject({ name: 'NoPictureError' });
});
