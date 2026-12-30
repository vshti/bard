import { expect, test, vi } from 'vitest';
import { EbookDownloads } from '../../src/app/ebookDownloads';

test('a connection that is back is told to the downloads below too', () => {
  const online = vi.fn();
  EbookDownloads.prototype.online.call({ base: { online }, timers: new Map() } as never);
  expect(online).toHaveBeenCalledOnce();
});
