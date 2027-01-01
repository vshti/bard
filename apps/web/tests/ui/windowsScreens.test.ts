// @vitest-environment jsdom
/** Plan 2.1: the first run in the Windows app. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { get } from 'svelte/store';
import SetupScreen from '../../src/ui/screens/Setup.svelte';
import DownloadsScreen from '../../src/ui/screens/Downloads.svelte';
import SettingsScreen from '../../src/ui/screens/Settings.svelte';
import { WEB_FEATURES, desktop, platformHas, signInError } from '../../src/ui/stores/app';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

let end: { yes: () => void; no: (why: string) => void };
const makeCtx = (state: string) => ({
  auth: {
    state: () => state,
    inBrowser: { openAgain: vi.fn(), giveUp: vi.fn(() => end.no('given_up')) },
    keyText: vi.fn(async () => 'my-id my-secret'),
    clientIdSuffix: async () => 'abc',
    setCredentials: vi.fn(),
    signIn: vi.fn(() => new Promise<void>((yes, no) => (end = { yes, no: (why) => no(new Error(why)) }))),
  },
  controller: { canSetVolume: false },
  services: { canMerge: () => false },
  local: { get: async () => undefined },
  drive: { listChildren: vi.fn(async () => []) },
  getRootId: () => null,
  downloads: { usage: async () => ({ perBook: {}, totalBytes: 0, quotaBytes: null }) },
  desktop: { downloadsFolder: async () => ({ path: 'C:\\Books', left: 0 }), chooseDownloadsFolder: vi.fn(async () => ({ path: 'D:\\Bard books', left: 0 })), beforeQuit: vi.fn() },
});

beforeEach(() => {
  location.hash = '';
  signInError.set(null);
  platformHas.set({ ...WEB_FEATURES, desktop: true });
});
afterEach(() => {
  cleanup();
  platformHas.set(WEB_FEATURES);
});

it('asks for a key of the type Desktop app, which needs no addresses', async () => {
  h.ctx = makeCtx('no-credentials');
  const { container } = render(SetupScreen);
  expect(await screen.findByText('Desktop app')).toBeTruthy();
  expect(container.textContent).not.toMatch(/origin|redirect/i);
});

it('while the browser has the sign-in, it says so and can open it again', async () => {
  const ctx = makeCtx('signed-out');
  h.ctx = ctx;
  render(SetupScreen);
  await fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));
  expect(await screen.findByText('Finish signing in in your browser')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Back/ })).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: 'Open the browser again' }));
  expect(ctx.auth.inBrowser.openAgain).toHaveBeenCalledOnce();
});

it('stopping it goes back without an error; one that fails says why', async () => {
  h.ctx = makeCtx('signed-out');
  render(SetupScreen);
  await fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));
  await fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  const again = await screen.findByRole('button', { name: 'Sign in with Google' });
  expect(get(signInError)).toBeNull();
  await fireEvent.click(again);
  end.no('missing_permission');
  await vi.waitFor(() => expect(get(signInError)?.message).toContain('every permission'));
});

it('copies the key for another device, and says when it could not', async () => {
  const ctx = makeCtx('signed-in');
  h.ctx = ctx;
  const writeText = vi.fn(async (_: string) => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  render(SettingsScreen);
  await fireEvent.click(await screen.findByRole('button', { name: 'Copy key' }));
  await screen.findByText(/^Copied\. Paste it/);
  expect(writeText).toHaveBeenCalledWith('my-id my-secret');
  writeText.mockRejectedValueOnce(new Error('no'));
  await fireEvent.click(screen.getByRole('button', { name: 'Copy key' }));
  await screen.findByText(/couldn't copy it/);
  expect(document.body.textContent).not.toContain('my-secret');
});

it('the settings say nothing of iPhones', () => {
  h.ctx = makeCtx('signed-in');
  const { container } = render(SettingsScreen);
  expect(container.textContent).toContain('Skip silence');
  expect(container.textContent).not.toMatch(/iPhone/);
});

it('shows where downloads lie, and lets them lie elsewhere', async () => {
  const ctx = makeCtx('signed-in');
  h.ctx = ctx;
  render(DownloadsScreen);
  await screen.findByText('C:\\Books');
  const change = screen.getByRole('button', { name: 'Change…' });
  await fireEvent.click(change);
  await screen.findByText('D:\\Bard books');
  ctx.desktop.chooseDownloadsFolder.mockRejectedValueOnce('read-only');
  await fireEvent.click(change);
  expect((await screen.findByRole('alert')).textContent).toContain("can't keep books");
});

it('the settings of the app itself: what Windows has counts, and a change it refuses is told', async () => {
  const has = { keepInTray: true, startWithWindows: false };
  const ctx = makeCtx('signed-in');
  const habits = {
    actOnWindow: vi.fn(),
    habits: async () => ({ ...has }),
    setKeepInTray: vi.fn(async (on: boolean) => void (has.keepInTray = on)),
    setStartWithWindows: vi.fn(async () => Promise.reject(new Error('no'))),
  };
  Object.assign(ctx.desktop, habits);
  h.ctx = ctx;
  desktop.set(ctx.desktop as never);
  render(SettingsScreen);
  const keep = await screen.findByLabelText<HTMLInputElement>('Keep playing when the window is closed');
  expect(keep.checked).toBe(true);
  await fireEvent.click(keep);
  await vi.waitFor(() => expect(habits.setKeepInTray).toHaveBeenCalledExactlyOnceWith(false));
  expect(screen.queryByRole('alert')).toBeNull();
  await fireEvent.click(screen.getByLabelText('Start with Windows'));
  expect((await screen.findByRole('alert')).textContent).toContain("Windows didn't take that change");
  await vi.waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('Start with Windows').checked).toBe(false));
  desktop.set(null);
});
