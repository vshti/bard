/** Plan 6.4: maps and booklets come once, stay on the device, and are what they say. */
import { expect, it, vi } from 'vitest';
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

it('asks Drive for a size it does not know', async () => {
  const b = bench(makePdf(['One']));
  const blob = await b.open({ fileId: 'p', name: 'P', kind: 'pdf', size: null, version: 'v' });
  expect([blob.type, b.drive.getFile.mock.calls.length]).toEqual(['application/pdf', 1]);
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
