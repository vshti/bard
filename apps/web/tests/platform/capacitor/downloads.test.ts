// @vitest-environment jsdom
/** Plan 3.2 Task 5: the page's side of the downloads that the native part makes. */
import { beforeEach, expect, test, vi } from 'vitest';
import type { Book } from '../../../src/core/types';
import type { DownloadStatus } from '../../../src/platform/types';
import { NativeDownloads } from '../../../src/platform/capacitor/downloads';
import { NativeLink } from '../../../src/platform/capacitor/nativeLink';
import { downloadOnWifiOnly } from '../../../src/ui/stores/playerPrefs';
import { failing, fakePlugin } from './link';

const WOK: Book = {
  id: 'wok', kind: 'folder', title: 'The Way of Kings', seriesId: null, seriesIndex: null, sidecars: {},
  parts: [
    { fileId: 'f1', name: 'a.m4b', ext: 'm4b', size: 1000, md5: 'aa', modifiedTime: '2026-01-01T00:00:00Z' },
    { fileId: 'f2', name: 'b.m4b', ext: 'm4b', size: 500 },
  ],
};
const settled = () => new Promise((resolve) => setTimeout(resolve));

function make() {
  const { plugin, say } = fakePlugin();
  const downloads = new NativeDownloads(plugin, new NativeLink(plugin));
  const told: Array<[string, DownloadStatus]> = [];
  downloads.subscribe((id, s) => told.push([id, s]));
  return { plugin, say, downloads, told };
}

beforeEach(() => downloadOnWifiOnly.set(true));

test('a book goes over with its files as Drive last listed them', async () => {
  const { plugin, downloads } = make();
  expect(downloads.available).toBe(true);
  await downloads.download(WOK);
  expect(plugin.download).toHaveBeenCalledWith({
    bookId: 'wok',
    title: 'The Way of Kings',
    parts: [{ fileId: 'f1', size: 1000, md5: 'aa', modified: '2026-01-01T00:00:00Z' }, { fileId: 'f2', size: 500 }],
  });
});

test('a call that fails shows on the book', async () => {
  const { plugin, downloads, told } = make();
  plugin.download.mockImplementation(failing('disk'));
  await expect(downloads.download(WOK)).rejects.toThrow();
  expect(told).toEqual([['wok', { state: 'error', message: 'disk' }]]);
});

test('each event is a state of the book', () => {
  const { say, downloads, told } = make();
  say({ type: 'download', bookId: 'wok', state: 'downloading', done: 0, total: 1500, waits: 'wifi' });
  expect(downloads.status('wok')).toEqual({ state: 'downloading', bytesDone: 0, bytesTotal: 1500, waits: 'wifi' });
  say({ type: 'download', bookId: 'wok', state: 'downloading', done: 700, total: 1500, waits: null });
  expect(downloads.status('wok')).toEqual({ state: 'downloading', bytesDone: 700, bytesTotal: 1500 });
  say({ type: 'download', bookId: 'wok', state: 'error', why: 'full' });
  expect(downloads.status('wok')).toEqual({ state: 'error', message: 'full', why: 'full' });
  say({ type: 'download', bookId: 'wok', state: 'error', why: 'other' });
  expect(downloads.status('wok')).toEqual({ state: 'error', message: 'other' });
  say({ type: 'download', bookId: 'wok', state: 'done', total: 1500 });
  expect(downloads.status('wok')).toEqual({ state: 'done', bytes: 1500 });
  expect(downloads.isDownloaded('wok')).toBe(true);
  say({ type: 'download', bookId: 'wok', state: 'none' });
  expect([downloads.status('wok').state, downloads.isDownloaded('wok')]).toEqual(['none', false]);
  expect(told).toHaveLength(6);
});

test('hydrate finds what is on the phone, on its way, and gone', async () => {
  const { plugin, say, downloads, told } = make();
  say({ type: 'download', bookId: 'old', state: 'done', total: 5 });
  told.length = 0;
  plugin.downloads.mockResolvedValue({
    whole: [{ bookId: 'wok', fileIds: ['f1', 'f2'], bytes: 1500 }],
    loading: [
      { bookId: 'wor', state: 'downloading', done: 40, total: 100, waits: null },
      { bookId: 'tress', state: 'error', why: 'signin' },
    ],
    freeBytes: 10_000,
  });
  await downloads.hydrate();
  expect(Object.fromEntries(told)).toEqual({
    old: { state: 'none' },
    wok: { state: 'done', bytes: 1500 },
    wor: { state: 'downloading', bytesDone: 40, bytesTotal: 100 },
    tress: { state: 'error', message: 'signin', why: 'signin' },
  });
  expect([downloads.isDownloaded('wok'), downloads.isDownloaded('wor'), downloads.isDownloaded('old')]).toEqual([true, false, false]);
  expect([downloads.hasPart('wok', 'f2'), downloads.hasPart('wok', 'f3'), downloads.hasPart('wor', 'f1')]).toEqual([true, false, false]);
  expect(await downloads.usage()).toEqual({ perBook: { wok: 1500 }, totalBytes: 1540, quotaBytes: 11_540 });
});

test('a book that came whole while the page watched has all its files', async () => {
  const { say, downloads } = make();
  await downloads.download(WOK);
  say({ type: 'download', bookId: 'wok', state: 'done', total: 1500 });
  expect([downloads.hasPart('wok', 'f1'), downloads.hasPart('wok', 'f2'), downloads.hasPart('wok', 'f3')]).toEqual([true, true, false]);
});

test('it asks again when Bard is back on the screen', async () => {
  const { plugin, say, downloads } = make();
  say({ type: 'screen', shown: false, atMs: 1 });
  expect(plugin.downloads).not.toHaveBeenCalled();
  plugin.downloads.mockResolvedValue({ whole: [{ bookId: 'wok', fileIds: ['f1'], bytes: 1 }], loading: [], freeBytes: 0 });
  say({ type: 'screen', shown: true, atMs: 2 });
  await vi.waitFor(() => expect(downloads.isDownloaded('wok')).toBe(true));
});

test('cancel and remove reach the phone, and remove waits for it', async () => {
  const { plugin, downloads } = make();
  downloads.cancel('wok');
  expect(plugin.cancelDownload).toHaveBeenCalledWith({ bookId: 'wok' });
  let gone = () => {};
  plugin.removeDownload.mockImplementation(() => new Promise((resolve) => (gone = resolve)));
  let done = false;
  const removing = downloads.remove('wok').then(() => (done = true));
  await settled();
  expect(done).toBe(false);
  gone();
  await removing;
});

test('the choice of the network goes over at the start and at each change', async () => {
  downloadOnWifiOnly.set(false);
  const { plugin } = make();
  expect(plugin.setDownloads.mock.calls).toEqual([[{ wifiOnly: false }]]);
  downloadOnWifiOnly.set(true);
  expect(plugin.setDownloads.mock.calls.at(-1)).toEqual([{ wifiOnly: true }]);
});

test('a choice the phone could not store is said again when Bard is back', async () => {
  const { plugin, say } = make();
  await settled();
  plugin.setDownloads.mockImplementationOnce(failing('disk'));
  downloadOnWifiOnly.set(false);
  await settled();
  say({ type: 'screen', shown: true, atMs: 1 });
  expect(plugin.setDownloads.mock.calls).toEqual([[{ wifiOnly: true }], [{ wifiOnly: false }], [{ wifiOnly: false }]]);
  await settled();
  say({ type: 'screen', shown: true, atMs: 1 });
  expect(plugin.setDownloads).toHaveBeenCalledTimes(3);
});
