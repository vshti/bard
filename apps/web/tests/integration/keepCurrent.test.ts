// @vitest-environment jsdom
/** What the listener is in the middle of is downloaded by itself, on the real Android platform and on the web. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadStates, keptByItself, library } from '../../src/ui/stores/app';
import { keepCurrentDownloaded } from '../../src/ui/stores/playerPrefs';
import { Phone, rest, wait } from './androidPhone';
import { BOOK, bootDevice, newDevice, openPlain, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';
import type { BootedApp } from './harness';

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  keepCurrentDownloaded.set(true);
});
afterEach(() => {
  keepCurrentDownloaded.set(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const state = () => get(downloadStates)[BOOK]?.state ?? 'none';
const book = () => get(library).books[BOOK]!;

describe('on a phone', () => {
  let phone: Phone;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(Date.parse('2026-12-24T10:00:00.000Z'));
    phone = new Phone(new FakeDrive());
  });
  afterEach(() => phone.kill());
  const loading = () => phone.account.loading.get(BOOK);
  async function hear(): Promise<void> {
    await phone.open();
    await phone.ctx.controller.seekBook(Math.round(totalMs() * 0.3));
    await phone.ctx.controller.saveNow();
    await wait(4_000);
  }

  it('it is asked for as one that nobody asked for, and is marked so', async () => {
    await phone.boot();
    await wait(4_000);
    expect(phone.account.loading.size).toBe(0);
    await hear();
    expect(loading()).toMatchObject({ byItself: true });
    phone.page.downloadEnds(BOOK);
    await rest();
    expect([state(), get(keptByItself).has(BOOK)]).toEqual(['done', true]);
  });

  it('on mobile data it is asked for too: the phone waits for Wi-Fi, also with Bard closed', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { type: 'cellular' } });
    await phone.boot();
    await hear();
    Reflect.deleteProperty(navigator, 'connection');
    expect(loading()).toMatchObject({ byItself: true });
  });

  it('switched off, nothing comes, and what is on its way ends', async () => {
    keepCurrentDownloaded.set(false);
    await phone.boot();
    await hear();
    expect(loading()).toBeUndefined();
    keepCurrentDownloaded.set(true);
    await rest();
    expect(loading()).toBeDefined();
    keepCurrentDownloaded.set(false);
    await rest();
    expect(loading()).toBeUndefined();
  });

  it('cancelled, in Bard or in the notification while Bard is away, it stays away until it is asked for', async () => {
    await phone.boot();
    await hear();
    phone.ctx.downloads.cancel(BOOK);
    await rest();
    await hear();
    expect([state(), loading()]).toEqual(['none', undefined]);
    await phone.ctx.downloads.download(book());
    await rest();
    expect(loading()!.byItself).toBeUndefined();
  });

  it('cancelled in the notification while Bard is away', async () => {
    await phone.boot();
    await hear();
    phone.kill();
    phone.account.loading.clear();
    await phone.boot();
    await hear();
    expect(loading()).toBeUndefined();
  });

  it('once finished it goes when it is no longer open; what was downloaded by hand stays', async () => {
    await phone.boot();
    await hear();
    phone.page.downloadEnds(BOOK);
    await rest();
    await phone.ctx.services.markFinished(BOOK, true);
    await wait(4_000);
    expect(phone.account.whole.size).toBe(1); // it is in the player
    await phone.open('f-tww');
    await phone.ctx.controller.seekBook(20_000);
    await phone.ctx.controller.saveNow();
    await wait(4_000);
    expect([phone.account.whole.size, get(keptByItself).has(BOOK)]).toEqual([0, false]);

    await phone.ctx.downloads.download(book());
    await rest();
    phone.page.downloadEnds(BOOK);
    await wait(4_000);
    expect(phone.account.whole.size).toBe(1);
  });
});

describe('on the web', () => {
  let app: BootedApp;
  afterEach(() => app.ctx.keepCurrent.stop()); // the next test would have it download for real
  async function heard(): Promise<void> {
    await openPlain(app);
    await app.ctx.controller.seekBook(Math.round(totalMs() * 0.3));
    await app.ctx.controller.saveNow();
  }
  const later = () => new Promise((r) => setTimeout(r, 3_400));

  it('not on mobile data', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { type: 'cellular' } });
    app = await bootDevice(new FakeDrive(), newDevice('A'));
    const asked = vi.spyOn(app.ctx.downloads, 'download');
    await heard();
    await later();
    expect(asked).not.toHaveBeenCalled();
    Reflect.deleteProperty(navigator, 'connection');
  }, 15_000);

  it('else it is asked for', async () => {
    app = await bootDevice(new FakeDrive(), newDevice('A'));
    const asked = vi.spyOn(app.ctx.downloads, 'download').mockResolvedValue();
    await heard();
    await later();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ id: BOOK }), { byItself: true });
  }, 15_000);
});
