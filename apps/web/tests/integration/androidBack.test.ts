// @vitest-environment jsdom
/** Plan 3.1 Task 11: Android's Back, in the real app over a scripted phone: one press takes away what is on top. */
import { get } from 'svelte/store';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import App from '../../src/App.svelte';
import { playerLayer } from '../../src/ui/playerLayer';
import { playerSheet } from '../../src/ui/stores/layout';
import { controllerState, editingBookId, openResult, settings } from '../../src/ui/stores/app';
import { Phone, rest, wait } from './androidPhone';
import { BOOK, remoteRecord } from './devices';
import { FakeDrive } from './fakeDrive';

const MIN = 60_000;
let drive: FakeDrive;
let phone: Phone;
const { phase } = playerLayer;
const left = (): number => phone.page.calls.filter((c) => c === 'leaveScreen').length;
async function back(): Promise<void> {
  phone.page.back();
  await wait(1_500);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T10:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  window.matchMedia = ((q: string) => ({ matches: q.includes('reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} })) as never;
  window.scrollTo = () => {};
  location.hash = '#/library';
  drive = new FakeDrive();
  phone = new Phone(drive);
  await phone.boot();
  render(App);
  await rest();
});
afterEach(() => {
  cleanup();
  playerSheet.set('');
  editingBookId.set(null);
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function player(): Promise<void> {
  await phone.open();
  location.hash = '#/player';
  await wait(1_000);
  expect(get(phase)).toBe('open');
}

test('sheet, player, Home, background: one after the other, and it plays on', async () => {
  await player();
  await phone.toggle();
  playerSheet.set('sleep');
  await rest();
  expect(screen.getByRole('dialog', { name: 'Sleep timer' })).toBeInTheDocument();
  await back();
  expect([screen.queryByRole('dialog'), location.hash, get(phase)]).toEqual([null, '#/player', 'open']);
  await back();
  expect([location.hash, get(phase)]).toEqual(['#/library', 'closed']);
  await back();
  expect([location.hash, left()]).toEqual(['#/', 0]);
  await back();
  expect([location.hash, left()]).toEqual(['#/', 1]);
  expect(get(controllerState)!.playing).toBe(true);
});

test('two sheets: the upper one goes first', async () => {
  await player();
  playerSheet.set('menu');
  await rest();
  editingBookId.set(BOOK);
  await rest();
  expect(screen.getAllByRole('dialog')).toHaveLength(2);
  await back();
  expect(get(editingBookId)).toBeNull();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  await back();
  expect(screen.queryAllByRole('dialog')).toHaveLength(0);
  expect(location.hash).toBe('#/player');
});

test('a drag under way is only cancelled', async () => {
  await player();
  const scene = document.querySelector('.player-scene')!;
  const at = (name: string, y: number): void => {
    const e = new PointerEvent(name, { bubbles: true, cancelable: true, clientX: 50, clientY: y, pointerId: 1, pointerType: 'touch', buttons: 1 });
    scene.dispatchEvent(e);
  };
  at('pointerdown', 100);
  at('pointermove', 130);
  at('pointermove', 600);
  expect(get(phase)).toBe('dragging');
  await back();
  expect([get(phase), location.hash]).toEqual(['open', '#/player']);
  at('pointerup', 600);
  await wait(1_000);
  expect([get(phase), location.hash]).toEqual(['open', '#/player']);
});

test('the question "which place?" stays, and Bard goes to the background', async () => {
  await phone.open();
  await phone.toggle();
  phone.player.reach(10 * MIN);
  await rest();
  await phone.toggle();
  await phone.open('f-wok-file');
  settings.update((s) => ({ ...s, followLastPosition: false }));
  vi.setSystemTime(Date.now() + 5 * MIN);
  const at = new Date().toISOString();
  drive.writeAppData(`progress/${BOOK}.json`, JSON.stringify({ ...remoteRecord(drive), partOffsetMs: 20 * MIN, bookPositionMs: 20 * MIN, listenedAt: at, updatedAt: at, deviceId: 'ipad', deviceName: 'iPad' }));
  await phone.open();
  expect(get(openResult)).not.toBeNull();
  await back();
  expect([get(openResult)?.kind, location.hash, left()]).toEqual(['other-device', '#/library', 1]);
});

test('an edit that has changed asks before it goes', async () => {
  editingBookId.set(BOOK);
  await wait(1_000);
  await fireEvent.input(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Another' } });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  await back();
  expect(confirm).toHaveBeenCalledOnce();
  expect(get(editingBookId)).toBe(BOOK);
  confirm.mockReturnValue(true);
  await back();
  expect(get(editingBookId)).toBeNull();
});

test('choosing a folder: up again first', async () => {
  vi.spyOn(phone.ctx.drive, 'listChildren').mockImplementation(async (id) => [{ id: `${id}+`, name: 'Audiobooks', isFolder: true, trashed: false }] as never);
  location.hash = '#/setup/folder';
  await wait(1_000);
  const row = document.querySelector<HTMLElement>('.setup-screen .folder-list button')!;
  await fireEvent.click(row);
  await rest();
  const crumbs = (): number => document.querySelectorAll('.setup-screen .crumbs .link').length;
  expect(crumbs()).toBe(1);
  await back();
  expect(crumbs()).toBe(0);
  expect(location.hash).toBe('#/setup/folder');
  await back();
  expect(location.hash).toBe('#/');
});

test('before the app is up, and after it is gone, Back goes to the background', async () => {
  cleanup();
  await back();
  expect(left()).toBe(1);
});
