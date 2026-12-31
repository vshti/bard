/** A file goes to native in pieces, and Android asks where to. */
import { expect, it, vi } from 'vitest';
import { PIECE } from '../../../src/platform/capacitor/pdf';
import { fileSaver } from '../../../src/platform/capacitor/saveFile';

it('sends all of it in order before it asks, and says whether a place was chosen', async () => {
  const done: string[] = [];
  const plugin = {
    putFile: vi.fn(async (o: { first: boolean; base64: string }) => void done.push(`${o.first} ${atob(o.base64).length}`)),
    saveFile: vi.fn(async (o: { name: string; type: string }) => {
      done.push(`${o.name} ${o.type}`);
      return { saved: false };
    }),
  };
  expect(await fileSaver(plugin)('a.json', new Blob([new Uint8Array(PIECE + 5)], { type: 'application/json' }))).toBe(false);
  expect(done).toEqual([`true ${PIECE}`, 'false 5', 'a.json application/json']);
});
