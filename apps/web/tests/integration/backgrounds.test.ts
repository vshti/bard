// @vitest-environment jsdom
/** The user's own pictures behind the book on Home: the same on every device, and gone from Drive when removed. */
import { Blob as NodeBlob } from 'node:buffer';
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { backgroundsOf } from '../../src/core/library/edits';
import type { CoverImage } from '../../src/core/sync/editStore';
import { bookBackgrounds, coverUrls } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice } from './devices';
import { FakeDrive } from './fakeDrive';

beforeEach(() => void vi.stubGlobal('Blob', NodeBlob)); // jsdom's own doesn't survive IndexedDB
afterEach(() => void vi.unstubAllGlobals());

const jpeg = (...data: number[]): CoverImage => ({ mime: 'image/jpeg', data: new Uint8Array(data) });
const bytes = async (image: Blob | null) => [...new Uint8Array(await image!.arrayBuffer())];
const pictures = async (app: Awaited<ReturnType<typeof bootDevice>>) =>
  (await app.ctx.drive.appDataList('edit-covers/')).map((f) => f.name).filter((name) => name.includes('!'));

test('added here, it shows on another device; replaced and removed, nothing of it stays in Drive', async () => {
  const drive = new FakeDrive();
  const [a, b] = [newDevice('A'), newDevice('B')];
  let app = await bootDevice(drive, a);
  expect(get(bookBackgrounds)).toEqual({});
  await app.ctx.services.saveBackground(BOOK, 'wide', jpeg(1, 2, 3));
  await app.ctx.services.saveBackground(BOOK, 'tall', jpeg(4, 5));
  await app.ctx.edits.sync();
  expect(await pictures(app)).toHaveLength(2);
  expect(Object.keys(get(coverUrls)).filter((id) => id.includes('!'))).toEqual([]); // not a cover

  app = await bootDevice(drive, b);
  await vi.waitFor(() => expect(Object.keys(get(bookBackgrounds)[BOOK] ?? {})).toHaveLength(2));
  expect(await bytes(await app.ctx.services.background(get(bookBackgrounds)[BOOK]!.wide!))).toEqual([1, 2, 3]);
  // Offline it is there from the first screen on.
  drive.offline = true;
  app = await bootDevice(drive, b);
  expect(await bytes(await app.ctx.services.background(get(bookBackgrounds)[BOOK]!.wide!))).toEqual([1, 2, 3]);
  drive.offline = false;

  await app.ctx.services.saveBackground(BOOK, 'wide', jpeg(9));
  await app.ctx.services.saveBackground(BOOK, 'tall', null);
  await app.ctx.edits.sync();
  expect(await pictures(app)).toEqual([expect.stringContaining('!wide-')]);
  await app.ctx.services.saveBackground(BOOK, 'wide', null);
  await app.ctx.edits.sync();
  expect(await pictures(app)).toEqual([]);

  app = await bootDevice(drive, a);
  await vi.waitFor(() => expect(get(bookBackgrounds)).toEqual({}));
});

test('only what is a background counts as one', () => {
  const cover = { at: '2026-12-30T00:00:00.000Z', value: 'x.jpg' };
  const all = Object.fromEntries(['b', 'b!audio', 'b!tall'].map((bookId) => [bookId, { schemaVersion: 1 as const, bookId, cover }]));
  expect(backgroundsOf(all)).toEqual({ b: { tall: 'x.jpg' } });
});
