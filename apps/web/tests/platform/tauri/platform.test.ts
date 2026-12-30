// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fetchCover } from '../../../src/core/covers/openLibrary';
import { createDesktopPlatform } from '../../../src/platform/tauri/platform';
import { DesktopPlayer } from '../../../src/platform/tauri/player';
import type { PlayerActionHandlers } from '../../../src/platform/types';
import { fakeShell } from './fakeShell';

const BOOK = { fileId: 'f1', url: 'https://bard.localhost/stream/f1?ext=m4b&size=9' };
let fake: ReturnType<typeof fakeShell>;
let audios: HTMLAudioElement[];
beforeEach(() => {
  fake = fakeShell();
  audios = [];
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const make = (): DesktopPlayer =>
  new DesktopPlayer(fake.shell, () => {
    const audio = new Audio();
    audios.push(audio);
    return audio;
  });
const told = () => fake.shell.mediaPlaying.mock.calls.map(([p]) => p);
const settle = () => new Promise((r) => setTimeout(r));
const handlers = () =>
  Object.fromEntries(['play', 'pause', 'seekBackward', 'seekForward', 'previousTrack', 'nextTrack', 'seekTo'].map((k) => [k, vi.fn()])) as unknown as PlayerActionHandlers;

test('Windows hears when it plays and pauses, and nothing of the loading between two files', async () => {
  const player = make();
  void player.load([BOOK, { ...BOOK, fileId: 'f2' }], 0, 0);
  await player.play();
  audios[0]!.dispatchEvent(new Event('playing'));
  await settle();
  player.pause();
  audios[0]!.dispatchEvent(new Event('pause'));
  await settle();
  expect(told()).toEqual(['none', 'paused', 'playing', 'paused']);
});

test('the place goes to Windows in seconds, with the speed, also while it is paused', async () => {
  const player = make();
  const last = () => fake.shell.mediaPlace.mock.calls.at(-1)?.[0];
  player.setRate(1.5);
  Object.defineProperty(audios[0]!, 'duration', { value: 60, configurable: true });
  await player.load([BOOK, BOOK], 0, 5000);
  audios[0]!.dispatchEvent(new Event('loadedmetadata'));
  expect(last()).toEqual({ position: 5, duration: 60, rate: 1.5 });
  await player.seek(0, 12_000);
  expect(last()).toEqual({ position: 12, duration: 60, rate: 1.5 });
  player.setRate(2);
  expect(last()!.rate).toBe(2);
  // Of the next book nothing is known yet.
  await player.load([{ ...BOOK, fileId: 'f9' }], 0, 0);
  expect(last()!.duration).toBe(0);
});

test('the cover goes over once, and one that comes too late not at all', async () => {
  const answers: Record<string, (r: Response) => void> = {};
  vi.stubGlobal('fetch', (url: string) => new Promise<Response>((done) => (answers[url] = done)));
  const player = make();
  const names = { title: 'Lantern', artist: 'Vale', album: 'Salt' };
  player.setMetadata({ ...names, artworkUrl: 'blob:a' });
  player.setMetadata({ ...names, title: 'Two', artworkUrl: 'blob:a' });
  player.setMetadata({ ...names, artworkUrl: 'blob:b' });
  answers['blob:b']!(new Response(new Uint8Array([2])));
  answers['blob:a']!(new Response(new Uint8Array([1])));
  await settle();
  await settle();
  expect(fake.shell.mediaNames.mock.calls.map(([n]) => n.title)).toEqual(['Lantern', 'Two', 'Lantern']);
  expect(fake.shell.mediaCover.mock.calls.map(([p]) => [...p])).toEqual([[2]]);
  player.setMetadata(names);
  await settle();
  expect(fake.shell.mediaCover.mock.calls.at(-1)![0]).toHaveLength(0);
});

test('a media key does what its button does', () => {
  const platform = createDesktopPlatform(fake.shell);
  fake.say({ type: 'media', action: 'play' }); // before there is a player
  const player = platform.createPlayer();
  const h = handlers();
  player.setActionHandlers(h);
  for (const action of ['play', 'pause', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack'] as const) fake.say({ type: 'media', action });
  fake.say({ type: 'media', action: 'seekto', seekTime: 7.5 });
  for (const f of Object.values(h)) expect(f).toHaveBeenCalledOnce();
  expect(h.seekTo).toHaveBeenCalledWith(7500);
});

test('quitting waits until the place is saved, and is not held up by one that cannot be', async () => {
  const { desktop } = createDesktopPlatform(fake.shell);
  let saved = () => {};
  const stop = desktop!.beforeQuit(() => new Promise<void>((r) => (saved = r)));
  fake.say({ type: 'quit' });
  await settle();
  expect(fake.shell.quitReady).not.toHaveBeenCalled();
  saved();
  await settle();
  expect(fake.shell.quitReady).toHaveBeenCalledTimes(1);
  desktop!.beforeQuit(() => Promise.reject(new Error('offline')));
  stop(); // of an older start, so the newer one stays
  fake.say({ type: 'quit' });
  await settle();
  expect(fake.shell.quitReady).toHaveBeenCalledTimes(2);
});

test('the sound of books comes from the Rust part, and may be read by the sound wave', () => {
  const made: HTMLAudioElement[] = [];
  const Real = Audio;
  vi.stubGlobal('Audio', function () {
    const a = new Real();
    made.push(a);
    return a;
  });
  const platform = createDesktopPlatform(fake.shell);
  platform.createPlayer();
  expect(made[0]!.crossOrigin).toBe('anonymous');
  const book = { id: 'b', parts: [{ fileId: 'f1', name: 'a.m4b', ext: 'm4b', size: 9 }] };
  expect(platform.sourcesFor!(book as never, false)[0]!.url).toMatch(/^https:\/\/bard\.localhost\/stream\/f1\?/);
});

test('downloads are made by the Rust part, which tells how they go', async () => {
  const platform = createDesktopPlatform(fake.shell);
  const downloads = platform.createDownloads(null as never);
  const book = { id: 'b', title: 'Lantern', parts: [{ fileId: 'f1', name: 'a.m4b', ext: 'm4b', size: 9 }] } as never;
  await downloads.download(book);
  expect(fake.shell.download).toHaveBeenCalledWith({ bookId: 'b', parts: [{ fileId: 'f1', size: 9, md5: null, modified: null }] });
  fake.say({ type: 'download', bookId: 'b', state: 'downloading', done: 3, total: 9, waits: 'connection' });
  expect(downloads.status('b')).toEqual({ state: 'downloading', bytesDone: 3, bytesTotal: 9, waits: 'connection' });
  fake.say({ type: 'download', bookId: 'b', state: 'done', total: 9 });
  expect([downloads.isDownloaded('b'), downloads.hasPart('b', 'f1')]).toEqual([true, true]);
  downloads.cancel('b');
  downloads.online!();
  expect(fake.shell.removeDownload).toHaveBeenCalledWith('b');
  expect(fake.shell.online).toHaveBeenCalledOnce();
});

test("a cover from Hardcover's site comes through the Rust part", async () => {
  const get = createDesktopPlatform(fake.shell).nativePicture!;
  const cover = { id: -1, title: 'T', thumbUrl: '', imageUrl: 'https://assets.hardcover.app/a.png' };
  expect((await fetchCover(cover, get)).size).toBe(2);
  expect(fake.shell.picture).toHaveBeenCalledWith(cover.imageUrl);
  fake.shell.picture.mockRejectedValueOnce(404);
  await expect(fetchCover(cover, get)).rejects.toMatchObject({ name: 'NoPictureError' });
  fake.shell.picture.mockRejectedValueOnce(0);
  await expect(fetchCover(cover, get)).rejects.toBeInstanceOf(TypeError);
});

test('what was told while the answer was on its way is newer than the answer', async () => {
  const downloads = createDesktopPlatform(fake.shell).createDownloads(null as never);
  let answer!: (all: Awaited<ReturnType<typeof fake.shell.downloads>>) => void;
  fake.shell.downloads.mockReturnValueOnce(new Promise((done) => (answer = done)));
  const asked = downloads.hydrate();
  fake.say({ type: 'download', bookId: 'b', state: 'none' });
  answer({ whole: [], loading: [{ bookId: 'b', state: 'downloading', done: 3, total: 9 }], freeBytes: 0 });
  await asked;
  expect(downloads.status('b').state).toBe('none');
});
