import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CoverTint, NativeEvent } from '../../../src/platform/capacitor/bridge';
import { NativeLink } from '../../../src/platform/capacitor/nativeLink';
import { NativePlayer } from '../../../src/platform/capacitor/player';
import type { PlayerActionHandlers } from '../../../src/platform/types';
import { failing, fakePlugin } from './link';

let plugin: ReturnType<typeof fakePlugin>['plugin'];
let say: (e: NativeEvent) => void;
let link: NativeLink;
let player: NativePlayer;
let read: ReturnType<typeof vi.fn<(url: string) => Promise<string>>>;
let tint: ReturnType<typeof vi.fn<(url: string, bookId: string) => Promise<CoverTint | null>>>;
const TINT: CoverTint = { tint1: '#111111', tint2: '#222222', accent: '#333333', accentOn: '#444444' };
const heard: unknown[] = [];
beforeEach(() => {
  ({ plugin, say } = fakePlugin());
  link = new NativeLink(plugin);
  read = vi.fn(async (url: string) => `image of ${url}`);
  tint = vi.fn(async () => TINT);
  player = new NativePlayer(link, read, tint);
  heard.length = 0;
  player.on('position', (...p) => heard.push(p));
  player.on('state', (s) => heard.push(s));
  player.on('partEnded', (p) => heard.push(`ended ${p}`));
});
afterEach(() => void vi.useRealTimers());

const SOURCES = ['f1', 'f2'].map((fileId) => ({ fileId, url: '/stream/x' }));
const state = (s: 'playing' | 'paused' | 'loading' | 'idle', wants = false): NativeEvent => ({ type: 'state', state: s, wants, trouble: null });
const turn = () => new Promise((resolve) => setImmediate(resolve));

test('passes commands on, with file ids and no addresses', async () => {
  await player.load(SOURCES, 1, 5_000);
  await player.play();
  await player.setRate(1.5);
  await player.pause();
  expect(plugin.load).toHaveBeenCalledWith({ fileIds: ['f1', 'f2'], partIndex: 1, offsetMs: 5_000 });
  expect(plugin.setRate).toHaveBeenCalledWith({ rate: 1.5 });
  expect([player.canSetVolume, player.canFade, player.canVisualize]).toEqual([false, true, false]);
  const uneven = { durationMs: 600_000, guessMs: 200_000, at: [0.5] };
  await player.load([{ fileId: 'f1', url: '', uneven }], 0, 0);
  expect(plugin.load).toHaveBeenLastCalledWith({ fileIds: ['f1'], partIndex: 0, offsetMs: 0, uneven: { f1: uneven } });
  const inside = { fileId: 'E', at: 9, size: 100, packed: null, of: 1000 };
  await player.load([{ fileId: 'E!a.mp3', url: '', inside }], 0, 0);
  expect(plugin.load).toHaveBeenLastCalledWith({ fileIds: ['E!a.mp3'], partIndex: 0, offsetMs: 0, inside: { 'E!a.mp3': inside } });
  await expect(player.load(SOURCES, 2, 0)).rejects.toBeInstanceOf(RangeError);
});

test('tells what the player says, a place with the time it was heard', () => {
  say(state('playing', true));
  say({ type: 'position', partIndex: 1, offsetMs: 7_000, atMs: 123 });
  say({ type: 'partEnded', partIndex: 1 });
  expect(heard).toEqual(['playing', [1, 7_000, 123], 'ended 1']);
  expect(player.where()).toEqual({ partIndex: 1, offsetMs: 7_000 });
});

/** The controller knows where it goes, and a step back before Play is no listening. */
test('a place on the way of its own seek is not told as listening', async () => {
  let arrive!: () => void;
  plugin.seek.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
  const seek = player.seek(0, 9_000);
  say({ type: 'position', partIndex: 0, offsetMs: 9_000, atMs: 1 });
  arrive();
  await seek;
  expect(heard).toEqual([]);
  expect(player.where()).toEqual({ partIndex: 0, offsetMs: 9_000 });
  say({ type: 'position', partIndex: 0, offsetMs: 9_100, atMs: 2 });
  expect(heard).toEqual([[0, 9_100, 2]]);
});

test('a pause while it opens a file is a pause', () => {
  say(state('playing', true));
  say(state('loading', true));
  say(state('playing', true));
  say(state('loading'));
  say(state('paused'));
  expect(heard).toEqual(['playing', 'loading', 'playing', 'paused', 'loading', 'paused']);
});

test('a player that is emptied while it plays has stopped', () => {
  say(state('playing', true));
  say(state('idle'));
  expect(heard).toEqual(['playing', 'paused', 'idle']);
});

/** A step back or forward is counted from there. */
test('after a load, where the last file stood is not where this one is', async () => {
  say({ type: 'position', partIndex: 0, offsetMs: 7_000, atMs: 1 });
  await player.load(SOURCES, 0, 60_000);
  expect(player.where()).toBeNull();
});

test.each(['refused', 'failed', 'disk', 'bad-call'])('only a load or seek that went wrong rejects: %s', async (code) => {
  for (const command of ['load', 'play', 'pause', 'seek', 'setRate', 'setVolume', 'setEffects'] as const) plugin[command].mockImplementation(failing(code));
  const moves = await Promise.allSettled([player.load(SOURCES, 0, 0), player.seek(0, 1)]);
  expect(moves.map((m) => m.status)).toEqual(Array(2).fill(code === 'refused' ? 'fulfilled' : 'rejected'));
  await player.play();
  await player.pause();
  await player.setRate(1);
  await player.setVolume(1);
  player.setEffects({ skipSilence: true, volumeBoost: false, calmLoud: false });
  await turn();
  expect(heard).toEqual([]);
});

test('no command waits for ever', async () => {
  vi.useFakeTimers();
  plugin.play.mockReturnValue(new Promise(() => {}));
  const played = player.play();
  await vi.advanceTimersByTimeAsync(5_000);
  await played;
  plugin.load.mockReturnValue(new Promise(() => {}));
  const loaded = player.load(SOURCES, 0, 0).catch((e: Error) => e.message);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await loaded).toMatch(/load/);
});

test('the effects go again once the place is the screens’', async () => {
  plugin.setEffects.mockImplementationOnce(failing('refused'));
  player.setEffects({ skipSilence: true, volumeBoost: true, calmLoud: false });
  await turn();
  await link.returned(1);
  expect(plugin.setEffects).toHaveBeenCalledTimes(2);
  plugin.returned.mockResolvedValueOnce({ back: { id: 2, place: null } });
  await link.returned(1);
  expect(plugin.setEffects).toHaveBeenCalledTimes(2);
});

test('does what a headset asks for', () => {
  vi.useFakeTimers();
  const h = Object.fromEntries(['play', 'pause', 'seekBackward', 'seekForward', 'previousTrack', 'nextTrack', 'seekTo', 'setSleep', 'extendSleep'].map((k) => [k, vi.fn()]));
  player.setActionHandlers(h as unknown as PlayerActionHandlers);
  for (const action of ['play', 'pause', 'back', 'forward'] as const) say({ type: 'action', action, atMs: 1 });
  say({ type: 'action', action: 'seek', partIndex: 1, offsetMs: 3_000, atMs: 1 });
  say({ type: 'action', action: 'sleep', sleep: { kind: 'minutes', endsAtMs: Date.now() + 15 * 60_000 }, atMs: 1 });
  say({ type: 'action', action: 'sleep', sleep: null, atMs: 1 });
  expect([h.play, h.pause, h.seekBackward, h.seekForward].map((f) => f!.mock.calls.length)).toEqual([1, 1, 1, 1]);
  say({ type: 'action', action: 'extendSleep', atMs: 1 });
  expect(h.extendSleep).toHaveBeenCalledOnce();
  expect(h.seekTo).toHaveBeenCalledWith(3_000, 1);
  expect(h.setSleep!.mock.calls).toEqual([[{ kind: 'minutes', minutes: 15 }], [null]]);
});

test('the cover goes once per book, after an edit, and is taken away with it', async () => {
  const meta = { title: 't', artist: 'a', album: 'b', bookId: 'b1' };
  player.setMetadata(meta);
  await turn();
  expect(plugin.putCover).not.toHaveBeenCalled(); // it may still come
  player.setMetadata({ ...meta, artworkUrl: 'blob:1' });
  player.setMetadata({ ...meta, title: 'next chapter', artworkUrl: 'blob:1' });
  await turn();
  player.setMetadata({ ...meta, artworkUrl: 'blob:2' });
  await turn();
  player.setMetadata(meta);
  await turn();
  expect(plugin.putCover.mock.calls.map(([o]) => o)).toEqual([
    { bookId: 'b1', base64: 'image of blob:1', tint: TINT },
    { bookId: 'b1', base64: 'image of blob:2', tint: TINT },
    { bookId: 'b1', base64: null, tint: null },
  ]);
});

test('a cover whose colours can’t be told goes without them', async () => {
  tint.mockRejectedValueOnce(new Error('no picture'));
  player.setMetadata({ title: 't', artist: 'a', album: 'b', bookId: 'b1', artworkUrl: 'blob:1' });
  await turn();
  expect(plugin.putCover.mock.calls).toEqual([[{ bookId: 'b1', base64: 'image of blob:1', tint: null }]]);
});

test('a cover that could not go is tried again, and an old one never comes last', async () => {
  const meta = { title: 't', artist: 'a', album: 'b', bookId: 'b1', artworkUrl: 'blob:1' };
  plugin.putCover.mockImplementationOnce(failing('failed'));
  player.setMetadata(meta);
  await turn();
  player.setMetadata(meta);
  await turn();
  expect(plugin.putCover).toHaveBeenCalledTimes(2);
  let slow!: (image: string) => void;
  read.mockReturnValueOnce(new Promise((resolve) => (slow = resolve)));
  player.setMetadata({ ...meta, bookId: 'b2', artworkUrl: 'blob:slow' });
  player.setMetadata({ ...meta, bookId: 'b3', artworkUrl: 'blob:3' });
  slow('late');
  await turn();
  expect(plugin.putCover.mock.calls.at(-1)![0]).toEqual({ bookId: 'b3', base64: 'image of blob:3', tint: TINT });
  expect(plugin.putCover).toHaveBeenCalledTimes(3);
});

test('a page that begins off screen hears it, however late it asks', async () => {
  say({ type: 'screen', shown: false, atMs: 5 });
  const screens: unknown[] = [];
  link.onScreen((e) => screens.push([e.shown, e.atMs]));
  await turn();
  expect(screens).toEqual([[false, 5]]);
});
