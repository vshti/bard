// @vitest-environment jsdom
/** Plan 3.2 Task 5: the page's side of the downloads that the native part makes. */
import { get } from 'svelte/store';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Book } from '../../../src/core/types';
import type { DownloadStatus } from '../../../src/platform/types';
import type { DownloadedPart } from '../../../src/platform/capacitor/bridge';
import { NativeDownloads } from '../../../src/platform/capacitor/downloads';
import { NativeLink } from '../../../src/platform/capacitor/nativeLink';
import { library } from '../../../src/ui/stores/app';
import { downloadOnWifiOnly } from '../../../src/ui/stores/playerPrefs';
import { failing, fakePlugin } from './link';

const WOK: Book = {
  id: 'wok', kind: 'folder', title: 'The Way of Kings', seriesId: null, seriesIndex: null, sidecars: {},
  parts: [
    { fileId: 'f1', name: 'a.m4b', ext: 'm4b', size: 1000, md5: 'aa', modifiedTime: '2026-01-01T00:00:00Z' },
    { fileId: 'f2', name: 'b.m4b', ext: 'm4b', size: 500 },
  ],
};
/** What the phone has of it. */
const here = (book: Book): DownloadedPart[] =>
  book.parts.map((p) => ({ fileId: p.fileId, size: p.size, md5: p.md5 ?? null, modified: p.modifiedTime ?? null }));
const listed = (book: Book) => library.set({ ...get(library), books: { [book.id]: book } });
const settled = () => new Promise((resolve) => setTimeout(resolve));

function make() {
  const { plugin, say } = fakePlugin();
  const downloads = new NativeDownloads(plugin, new NativeLink(plugin));
  const told: Array<[string, DownloadStatus]> = [];
  downloads.subscribe((id, s) => told.push([id, s]));
  return { plugin, say, downloads, told };
}

beforeEach(() => {
  downloadOnWifiOnly.set(true);
  library.set({ ...get(library), books: {} });
});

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

test('of an ebook its EPUB goes over, and again once Drive has another', async () => {
  const { plugin, say, downloads } = make();
  const emma: Book = { ...WOK, id: 'emma', title: 'Emma', parts: [], epub: { fileId: 'emma', name: 'a.epub', size: 9, md5: 'aa' } };
  await downloads.download(emma);
  expect(plugin.download).toHaveBeenLastCalledWith({ bookId: 'emma', title: 'Emma', parts: [{ fileId: 'emma', size: 9, md5: 'aa' }] });
  say({ type: 'download', bookId: 'emma', state: 'done', total: 9 });
  listed(emma);
  expect(plugin.download).toHaveBeenCalledTimes(1);
  listed({ ...emma, epub: { ...emma.epub!, size: 10, md5: 'bb' } });
  expect(plugin.download).toHaveBeenCalledTimes(2);
});

test('nor an ebook whose size is not known', async () => {
  const { plugin, downloads } = make();
  await expect(downloads.download({ ...WOK, parts: [], epub: { fileId: 'wok', name: 'a.epub', size: 0 } })).rejects.toThrow();
  expect(plugin.download).not.toHaveBeenCalled();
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
    whole: [{ bookId: 'wok', parts: here(WOK), bytes: 1500 }],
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
  plugin.downloads.mockResolvedValue({ whole: [{ bookId: 'wok', parts: here(WOK), bytes: 1 }], loading: [], freeBytes: 0 });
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

/** What plays from the phone would else be another recording than the places of the other devices are of. */
test.each([
  ['another size', { size: 1200 }],
  ['another md5', { md5: 'bb', modifiedTime: '2026-02-01T00:00:00Z' }],
  ['no md5, and written later', { md5: undefined, modifiedTime: '2026-02-01T00:00:00Z' }],
])('a downloaded file that was replaced in Drive is loaded again: %s', async (_, change) => {
  const { plugin, downloads } = make();
  plugin.downloads.mockResolvedValue({ whole: [{ bookId: 'wok', parts: here(WOK), bytes: 1500 }], loading: [], freeBytes: 0 });
  await downloads.hydrate();
  listed(WOK);
  expect(plugin.download).not.toHaveBeenCalled();
  const now = { ...WOK, parts: [{ ...WOK.parts[0]!, ...change }, WOK.parts[1]!] };
  listed(now);
  listed(now);
  expect(plugin.download).toHaveBeenCalledTimes(1);
  expect(plugin.download).toHaveBeenCalledWith(expect.objectContaining({ parts: [expect.objectContaining({ fileId: 'f1', size: now.parts[0]!.size }), { fileId: 'f2', size: 500 }] }));
});

test('also one that was replaced before the phone said what it has', async () => {
  const { plugin, downloads } = make();
  listed({ ...WOK, parts: [{ ...WOK.parts[0]!, size: 1200 }, WOK.parts[1]!] });
  plugin.downloads.mockResolvedValue({ whole: [{ bookId: 'wok', parts: here(WOK), bytes: 1500 }], loading: [], freeBytes: 0 });
  await downloads.hydrate();
  expect(plugin.download).toHaveBeenCalledTimes(1);
});

test('a file that was only touched, moved, added or taken away loads nothing', async () => {
  const { plugin, downloads } = make();
  plugin.downloads.mockResolvedValue({ whole: [{ bookId: 'wok', parts: here(WOK), bytes: 1500 }], loading: [], freeBytes: 0 });
  await downloads.hydrate();
  listed({ ...WOK, parts: [{ ...WOK.parts[1]!, fileId: 'f3' }, { ...WOK.parts[0]!, modifiedTime: '2026-02-01T00:00:00Z' }] });
  library.set({ ...get(library), books: {} });
  expect(plugin.download).not.toHaveBeenCalled();
});

test('a book that was asked for here and came whole is watched too', async () => {
  const { plugin, say, downloads } = make();
  await downloads.download(WOK);
  say({ type: 'download', bookId: 'wok', state: 'done', total: 1500 });
  listed({ ...WOK, parts: [{ ...WOK.parts[0]!, size: 1200 }, WOK.parts[1]!] });
  expect(plugin.download).toHaveBeenCalledTimes(2);
});

test('a file of unknown size is not asked for, and what is there of the book stays', async () => {
  const { plugin, downloads } = make();
  const unknown: Book = { ...WOK, parts: [{ fileId: 'f1', name: 'a.m4b', ext: 'm4b', size: 0, sizeUnknown: true }, WOK.parts[1]!] };
  await expect(downloads.download(unknown)).rejects.toThrow();
  expect([plugin.download.mock.calls, downloads.status('wok').state, downloads.isDownloaded('wok')]).toEqual([[], 'error', false]);

  plugin.downloads.mockResolvedValue({ whole: [{ bookId: 'wok', parts: here(WOK), bytes: 1500 }], loading: [], freeBytes: 0 });
  await downloads.hydrate();
  listed(unknown);
  await settled();
  expect([plugin.download.mock.calls, downloads.isDownloaded('wok')]).toEqual([[], true]);
});
