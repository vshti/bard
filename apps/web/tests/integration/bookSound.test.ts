// @vitest-environment jsdom
/** Skip silence and the boost stay with each book, on every device. */
import { get } from 'svelte/store';
import { expect, test, vi } from 'vitest';
import { bookSounds, effectsNow, library, settings } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, openPlain } from './devices';
import { FakeDrive } from './fakeDrive';

const other = () => Object.values(get(library).books).find((b) => b.id !== BOOK && !b.epub)!;

test('each book plays with its own, and Settings with the rest', async () => {
  const app = await bootDevice(new FakeDrive(), newDevice('A'));
  await openPlain(app);
  app.ctx.services.setEffects(BOOK, { skipSilence: true });
  expect(app.player.effects).toEqual({ skipSilence: true, volumeBoost: false, calmLoud: false });
  expect(get(settings).skipSilence).toBe(false);
  await app.ctx.openBook(other());
  expect(app.player.effects).toEqual({ skipSilence: false, volumeBoost: false, calmLoud: false });
  await app.ctx.persistSettings({ ...get(settings), volumeBoost: true });
  expect(app.player.effects).toEqual({ skipSilence: false, volumeBoost: true, calmLoud: false });
  app.ctx.services.setEffects(other().id, { volumeBoost: false });
  expect(app.player.effects).toEqual({ skipSilence: false, volumeBoost: false, calmLoud: false });
  await openPlain(app);
  expect(app.player.effects).toEqual({ skipSilence: true, volumeBoost: true, calmLoud: false });
});

test('it is the same on another device, and still there without a connection', async () => {
  const drive = new FakeDrive();
  const [a, b] = [newDevice('A'), newDevice('B')];
  let app = await bootDevice(drive, a);
  app.ctx.services.setEffects(BOOK, { volumeBoost: true });
  await vi.waitFor(() => expect(drive.appData('sound.json')?.text).toContain(BOOK), { timeout: 4000 });
  app = await bootDevice(drive, b);
  await vi.waitFor(() => expect(get(bookSounds)[BOOK]).toEqual({ volumeBoost: true }));
  drive.offline = true;
  app = await bootDevice(drive, b);
  expect(get(bookSounds)[BOOK]).toEqual({ volumeBoost: true });
  drive.offline = false;
  await openPlain(app);
  expect(get(effectsNow).volumeBoost).toBe(true);
  expect(app.player.effects?.volumeBoost).toBe(true);
});
