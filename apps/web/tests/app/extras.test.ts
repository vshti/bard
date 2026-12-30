/** Plan 6.4: maps and booklets come once, stay on the device, and are what they say. */
import { expect, it, vi } from 'vitest';
import { DriveApiError } from '../../src/core/drive/driveClient';
import { createExtras, EXTRAS_KEY } from '../../src/app/extras';
import type { Extra } from '../../src/core/types';
import { makePdf } from '../../src/dev/makePdf';
import { Kv } from '../fakes/kv';

const PNG = new Uint8Array(5 * 1024 * 1024);
PNG.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const map: Extra = { fileId: 'map', name: 'Map', kind: 'picture', size: PNG.length, version: 'v1' };

function bench(bytes: Uint8Array) {
  const local = new Kv();
  const drive = {
    offline: false,
    getFile: vi.fn(async () => ({ size: String(bytes.length) })),
    readRange: vi.fn(async (_id: string, at: number, length: number) => {
      if (drive.offline) throw new TypeError('Failed to fetch');
      return bytes.slice(at, at + length);
    }),
  };
  const extras = createExtras({ local: local as never, drive: drive as never });
  const open = (e: Extra, signal = new AbortController().signal) => extras.open(e, { signal });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  return { local, drive, extras, open, settle };
}
const why = (p: Promise<unknown>) => p.then(() => 'shown', (e: { why?: string; name: string }) => e.why ?? e.name);

it('comes in pieces, and the next time from this device', async () => {
  const b = bench(PNG);
  const shares: number[] = [];
  const blob = await b.extras.open(map, { signal: new AbortController().signal, onProgress: (s) => shares.push(s) });
  expect([blob.size, blob.type, b.drive.readRange.mock.calls.length, shares]).toEqual([PNG.length, 'image/png', 2, [4 / 5, 1]]);
  await b.settle();
  b.drive.offline = true;
  expect((await b.open(map)).size).toBe(PNG.length);
  // A newer version isn't that one.
  expect(await why(b.open({ ...map, version: 'v2' }))).toBe('offline');
});

it('takes the size from Drive, whatever the library knew', async () => {
  const b = bench(makePdf(['One']));
  const blob = await b.open({ fileId: 'p', name: 'P', kind: 'pdf', size: 3, version: 'v' });
  expect([blob.type, blob.size]).toEqual(['application/pdf', makePdf(['One']).length]);
});

it('a page that calls itself a map or a PDF is not shown', async () => {
  const b = bench(new TextEncoder().encode('<!doctype html><script>alert(1)</script>'));
  expect(await why(b.open(map))).toBe('damaged');
  expect(await why(b.open({ ...map, kind: 'pdf' }))).toBe('damaged');
  expect(await b.local.get(EXTRAS_KEY)).toBeUndefined();
});

it('closed meanwhile, it ends quietly', async () => {
  const b = bench(PNG);
  const stop = new AbortController();
  const p = b.open(map, stop.signal);
  stop.abort();
  b.drive.offline = true;
  expect(await why(p)).toBe('AbortError');
});

it('one that came only in part is not kept', async () => {
  const b = bench(PNG);
  b.drive.readRange.mockImplementation(async (_id, at) => PNG.slice(at, at + 10));
  expect(await why(b.open(map))).toBe('offline');
  await b.settle();
  expect(await b.local.get(EXTRAS_KEY)).toBeUndefined();
});

it('one that is gone from Drive says so', async () => {
  const b = bench(PNG);
  b.drive.getFile.mockRejectedValue(new DriveApiError(404, 'File not found'));
  expect(await why(b.open(map))).toBe('gone');
});

it('those looked at longest ago make room', async () => {
  const b = bench(PNG);
  await b.local.set(EXTRAS_KEY, [
    { fileId: 'new', version: '1', bytes: 100 * 1024 * 1024 },
    { fileId: 'old', version: '1', bytes: 99 * 1024 * 1024 },
  ]);
  await b.local.set('extra/old', new Blob(['old']));
  await b.open(map);
  await b.settle();
  expect((await b.local.get<{ fileId: string }[]>(EXTRAS_KEY))!.map((k) => k.fileId)).toEqual(['map', 'new']);
  expect(await b.local.get('extra/old')).toBeUndefined();
});
