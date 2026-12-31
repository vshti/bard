// @vitest-environment jsdom
/** The notice of a new version of the app, and its row in Settings. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { appUpdate, updateDismissed } from '../../src/app/appUpdate';
import AppUpdateToast from '../../src/ui/components/AppUpdateToast.svelte';
import UpdateSettings from '../../src/ui/screens/UpdateSettings.svelte';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => ({ ...(await importOriginal<object>()), getAppContext: () => h.ctx }));

const make = (over = {}) => {
  const appUpdates = { version: async () => '0.1', check: vi.fn(async (): Promise<string | null> => null), load: vi.fn(async () => {}), install: vi.fn(async () => {}), ...over };
  return (h.ctx = { appUpdates, controller: { pausePlaying: async () => {} } } as never) as { appUpdates: typeof appUpdates };
};
beforeEach(() => {
  appUpdate.set({ is: 'none' });
  updateDismissed.set(null);
});
afterEach(() => cleanup());

it('says that there is a new version, and one tap installs it', async () => {
  const ctx = make();
  render(AppUpdateToast);
  expect(screen.queryByRole('status')).toBeNull();
  appUpdate.set({ is: 'there', version: '2' });
  expect(await screen.findByText('New version of Bard')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Update' }));
  await vi.waitFor(() => expect(ctx.appUpdates.install).toHaveBeenCalledOnce());
  expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
});

it('put away, it stays away until there is a newer one', async () => {
  make();
  render(AppUpdateToast);
  appUpdate.set({ is: 'there', version: '2' });
  await fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('status')).toBeNull();
  appUpdate.set({ is: 'there', version: '3' });
  expect(await screen.findByText('New version of Bard')).toBeTruthy();
});

it('Settings looks when asked, and says what came of it', async () => {
  const ctx = make();
  render(UpdateSettings, { ctx: h.ctx as never, updates: ctx.appUpdates });
  expect(await screen.findByText('0.1')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
  expect(await screen.findByText('This is the newest version.')).toBeTruthy();
  ctx.appUpdates.check.mockRejectedValueOnce('offline');
  await fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
  expect(await screen.findByText(/couldn't look/)).toBeTruthy();
  ctx.appUpdates.check.mockResolvedValue('2');
  ctx.appUpdates.load.mockRejectedValue({ code: 'not-allowed' });
  await fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
  await fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
  expect(await screen.findByText(/Auto Blocker/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});
