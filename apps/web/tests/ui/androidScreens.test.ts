// @vitest-environment jsdom
/**
 * Plan 3.1 Task 11: the screens on a platform without a sound to draw, and with downloads made by the phone (plan 3.2). The web's
 * own are in the tests of each screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import App from '../../src/App.svelte';
import BookMenu from '../../src/ui/components/BookMenu.svelte';
import BookTile from '../../src/ui/components/BookTile.svelte';
import TabBar from '../../src/ui/components/TabBar.svelte';
import DownloadsScreen from '../../src/ui/screens/Downloads.svelte';
import LibraryScreen from '../../src/ui/screens/Library.svelte';
import SettingsScreen from '../../src/ui/screens/Settings.svelte';
import SetupScreen from '../../src/ui/screens/Setup.svelte';
import { guardRedirect, parseRoute, setupStepFor } from '../../src/ui/router';
import { DEFAULT_SETTINGS, WEB_FEATURES, authState, oldSignIn, downloadStates, library, platformHas, settings, type Book } from '../../src/ui/stores/app';
import { updateReady } from '../../src/app/serviceWorker';
import type { Along, DownloadStatus } from '../../src/platform/types';
import { setEInk } from '../../src/ui/stores/eInk';
import { downloadOnWifiOnly, lockLines, pauseOnUnplug, resumeAfterCall, shakeToExtend, voicePhone } from '../../src/ui/stores/playerPrefs';
import { libraryChoice } from '../../src/ui/stores/libraryChoice';
import { EVERYTHING } from '../../src/ui/libraryChoice';
beforeEach(() => libraryChoice.set(EVERYTHING));

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, startApp: vi.fn(async () => {}), getAppContext: () => h.ctx };
});

const ANDROID = { downloads: true, ebookSound: true, wave: false, phoneSettings: true };
const WOK: Book = {
  id: 'wok', kind: 'folder', title: 'The Way of Kings', seriesId: null, seriesIndex: null, sidecars: {},
  parts: [{ fileId: 'f', name: 'a.m4b', ext: 'm4b', size: 9 }],
};

function makeCtx(state: string, rootId: string | null = null, old = false) {
  return {
    auth: { state: () => state, signIn: vi.fn(async () => {}), setCredentials: vi.fn(async () => {}), isOldWay: () => old, inBrowser: { openAgain: vi.fn(), giveUp: vi.fn() }, clientIdSuffix: async () => null },
    drive: { listChildren: vi.fn(async () => [{ id: 'a', name: 'Audiobooks', isFolder: true, trashed: false }]) },
    local: { get: async () => undefined },
    services: { canMerge: () => false },
    controller: { canSetVolume: false },
    getRootId: () => rootId,
    setRootId: vi.fn(async () => {}),
    persistSettings: vi.fn(async () => {}),
  };
}

beforeEach(() => {
  location.hash = '';
  window.matchMedia = ((q: string) => ({ matches: q.includes('min-width: 900px'), media: q, addEventListener() {}, removeEventListener() {} })) as never;
  platformHas.set(ANDROID);
  settings.set({ ...DEFAULT_SETTINGS });
  library.set({ rootId: 'root', rootName: 'Audiobooks', books: { wok: WOK }, series: {}, top: [{ type: 'book', id: 'wok' }] });
  pauseOnUnplug.set(true);
  resumeAfterCall.set(true);
  downloadOnWifiOnly.set(true);
  shakeToExtend.set(true);
});
afterEach(() => {
  cleanup();
  platformHas.set(WEB_FEATURES);
  authState.set('no-credentials');
  oldSignIn.set(false);
});

describe('the first run, and the switch to a key of their own', () => {
  const KEY = '12-abc.apps.googleusercontent.com GOCSPX-a-made-up-secret';
  const paste = async (): Promise<void> => void (await fireEvent.input(await screen.findByLabelText('Client ID'), { target: { value: KEY } }));

  it('begins with the key, also when somebody asks for the sign-in without one', () => {
    for (const step of [undefined, 'key', 'signin'] as const) expect(setupStepFor('no-credentials', false, step)).toBe(1);
    expect(guardRedirect('no-credentials', false, parseRoute('#/'))).toBe('#/setup/key');
    expect(guardRedirect('no-credentials', false, parseRoute('#/guide'))).toBeNull();
  });

  it('takes both halves of the key from one field, and goes on to the sign-in in the browser', async () => {
    const ctx = makeCtx('no-credentials');
    h.ctx = ctx;
    const { container } = render(SetupScreen);
    expect(await screen.findByText('Step 1 of 4')).toBeTruthy();
    expect(container.textContent).toContain('Desktop app');
    expect(container.textContent).not.toMatch(/redirect|origin/i);
    await paste();
    expect([screen.getByLabelText<HTMLInputElement>('Client ID').value, screen.getByLabelText<HTMLInputElement>('Client secret').value]).toEqual(KEY.split(' '));
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(ctx.auth.setCredentials).toHaveBeenCalledWith({ clientId: KEY.split(' ')[0], clientSecret: KEY.split(' ')[1] });
    ctx.auth.signIn.mockReturnValue(new Promise(() => {}));
    await fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Open the browser again' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect([ctx.auth.inBrowser.openAgain, ctx.auth.inBrowser.giveUp].map((f) => f.mock.calls.length)).toEqual([1, 1]);
  });

  it('who is signed in the old way hears that all stays, can put it off, and comes to the sign-in, not to the folders', async () => {
    location.hash = '#/setup/key';
    h.ctx = makeCtx('signed-in', 'root', true);
    const { container } = render(SetupScreen);
    expect(await screen.findByText('Step 1 of 2')).toBeTruthy();
    expect(container.textContent).toContain('Your books, places and downloads stay');
    await paste();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(location.hash).toBe('#/');
  });

  it('asks for it on every screen but Setup, and not again once put off', async () => {
    localStorage.clear();
    h.ctx = makeCtx('signed-in', 'root', true);
    authState.set('signed-in');
    oldSignIn.set(true);
    render(App);
    await fireEvent.click(await screen.findByRole('button', { name: 'Add key' }));
    await vi.waitFor(() => expect(location.hash).toBe('#/setup/key'));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Add key' })).toBeNull());
    location.hash = '#/';
    await fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('button', { name: 'Add key' })).toBeNull();
    cleanup();
    render(App);
    await vi.waitFor(() => expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Add key' })).toBeNull();
  });

  it('the settings lead to it without signing out', async () => {
    h.ctx = makeCtx('signed-in', 'root', true);
    render(SettingsScreen);
    expect(screen.queryByRole('button', { name: 'Copy key' })).toBeNull();
    await fireEvent.click(await screen.findByRole('button', { name: /Google key.*Add yours/ }));
    expect(location.hash).toBe('#/setup/key');
  });

  it('says nothing of an update, which the phone brings by itself', async () => {
    h.ctx = makeCtx('signed-in', 'root');
    authState.set('signed-in');
    updateReady.set(true);
    render(App);
    await vi.waitFor(() => expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy());
    expect(screen.queryByText('Update ready')).toBeNull();
    platformHas.set(WEB_FEATURES);
    expect(await screen.findByText('Update ready')).toBeTruthy();
    updateReady.set(false);
  });

  it('the app sends a new listener to the sign-in', async () => {
    h.ctx = makeCtx('signed-out');
    authState.set('signed-out');
    render(App);
    await vi.waitFor(() => expect(location.hash).toBe('#/setup/signin'));
  });
});

describe('without downloads', () => {
  beforeEach(() => platformHas.set({ ...ANDROID, downloads: false }));

  it('there is no Downloads in the tabs or the sidebar, and its address leads home', async () => {
    const tabs = render(TabBar, { current: 'home' });
    expect(tabs.container.querySelectorAll('a')).toHaveLength(4);
    expect(screen.queryByRole('link', { name: 'Downloads' })).toBeNull();
    cleanup();
    h.ctx = makeCtx('signed-in', 'root');
    authState.set('signed-in');
    location.hash = '#/downloads';
    render(App);
    await vi.waitFor(() => expect(location.hash).toBe('#/'));
    expect(screen.queryByRole('link', { name: 'Downloads' })).toBeNull();
  });

  it('a book offers none, and its tile says nothing of streaming', () => {
    h.ctx = makeCtx('signed-in', 'root');
    render(BookMenu, { book: WOK });
    expect(screen.queryByRole('button', { name: /download/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Mark finished' })).toBeTruthy();
    cleanup();
    const noop = () => {};
    const { container } = render(BookTile, { book: WOK, onOpen: noop, onMenu: noop, onPressStart: noop, onPressEnd: noop });
    expect(container.querySelector('.status')).toBeNull();
    expect(screen.getByRole('button', { name: /^The Way of Kings,|^The Way of Kings$/ }).getAttribute('aria-label')).not.toMatch(/stream|download/);
  });

  it('the library has no such filter', () => {
    h.ctx = makeCtx('signed-in', 'root');
    render(LibraryScreen, { mode: 'library' });
    expect(screen.queryByRole('button', { name: 'Downloaded' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Finished' })).toBeTruthy();
  });
});

describe('downloads on the phone', () => {
  const show = (state: Record<string, DownloadStatus>) => {
    const downloads = {
      usage: async () => ({ perBook: {}, totalBytes: 0, quotaBytes: null }),
      cancel: vi.fn(),
      download: vi.fn(async () => {}),
    };
    h.ctx = { ...makeCtx('signed-in', 'root'), downloads };
    downloadStates.set(state);
    return { downloads, ...render(DownloadsScreen) };
  };
  const row = () => screen.getByText('The Way of Kings').closest('li')!;
  afterEach(() => downloadStates.set({}));

  it.each([
    ['wifi', 'Waiting for Wi-Fi'],
    ['connection', 'Waiting for a connection'],
    ['turn', 'Waiting'],
  ] as const)('says what a download waits for: %s', (waits, text) => {
    show({ wok: { state: 'downloading', bytesDone: 1_000_000, bytesTotal: 4_000_000, waits } });
    expect(row().querySelector('.dl-size')!.textContent).toBe(`1 MB of 4 MB · ${text}`);
  });

  it.each([
    ['full', 'Not enough room on this phone'],
    ['signin', 'Sign in again, then retry'],
    ['gone', 'This file is no longer in Drive'],
    ['changed', 'This file changed in Drive. Refresh your library, then retry'],
    [undefined, 'Download failed'],
  ] as const)('says why a download failed: %s', async (why, text) => {
    const { downloads } = show({ wok: { state: 'error', message: 'm', why } });
    expect(row()).toHaveTextContent(text);
    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(downloads.download).toHaveBeenCalledWith(WOK);
    // What is there of it stays on the phone until this.
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(downloads.cancel).toHaveBeenCalledWith('wok');
  });

  it('says that they go with Bard, and on the web neither that nor a way to cancel what failed', () => {
    show({ wok: { state: 'error', message: 'm' } });
    expect(screen.getByText('Downloads are removed if you uninstall Bard.')).toBeTruthy();
    cleanup();
    platformHas.set(WEB_FEATURES);
    show({ wok: { state: 'error', message: 'm' } });
    expect(screen.queryByText(/uninstall/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});

describe('Settings on the phone', () => {
  it('extends the sleep timer with a shake, unless chosen otherwise on this phone', async () => {
    h.ctx = makeCtx('signed-in', 'root');
    render(SettingsScreen);
    const shake = screen.getByRole('checkbox', { name: 'Shake to extend sleep timer' }) as HTMLInputElement;
    expect(shake.checked).toBe(true);
    await fireEvent.click(shake);
    expect(localStorage.getItem('bard-shake-to-extend')).toBe('false');
  });

  it('keeps the spoken lines off the lock screen, unless chosen otherwise on this phone', async () => {
    h.ctx = makeCtx('signed-in', 'root');
    render(SettingsScreen);
    const lines = screen.getByRole('checkbox', { name: 'Spoken lines on the lock screen' }) as HTMLInputElement;
    expect(lines.checked).toBe(false);
    await fireEvent.click(lines);
    expect(localStorage.getItem('bard-lock-lines')).toBe('true');
    lockLines.set(false);
  });

  it('downloads on Wi-Fi only, unless chosen otherwise on this phone', async () => {
    const ctx = makeCtx('signed-in', 'root');
    h.ctx = ctx;
    render(SettingsScreen);
    const wifi = screen.getByRole('checkbox', { name: 'Download on Wi-Fi only' }) as HTMLInputElement;
    expect(wifi.checked).toBe(true);
    await fireEvent.click(wifi);
    expect(localStorage.getItem('bard-download-on-wifi-only')).toBe('false');
    expect(ctx.persistSettings).not.toHaveBeenCalled();
  });

  it('has the two switches of the phone, both on, and keeps them out of what is synced', async () => {
    const ctx = makeCtx('signed-in', 'root');
    h.ctx = ctx;
    render(SettingsScreen);
    const unplug = screen.getByRole('checkbox', { name: 'Pause when headphones disconnect' }) as HTMLInputElement;
    const call = screen.getByRole('checkbox', { name: 'Resume after a call' }) as HTMLInputElement;
    expect([unplug.checked, call.checked]).toEqual([true, true]);
    await fireEvent.click(unplug);
    await fireEvent.click(call);
    expect(localStorage.getItem('bard-pause-on-unplug')).toBe('false');
    expect(localStorage.getItem('bard-resume-after-call')).toBe('false');
    expect(ctx.persistSettings).not.toHaveBeenCalled();
  });

  describe('reading along with the phone', () => {
    let along: Along;
    let allows: boolean;
    const phone = {
      look: vi.fn(async () => ({ ...along })),
      allow: vi.fn(async () => (allows && along.state === 'not-allowed' && (along.state = 'on'), along.state !== 'not-allowed')),
      setTells: vi.fn(async (on: boolean) => void (along.tells = on)),
      openSettings: vi.fn(async () => {}),
    };
    beforeEach(() => {
      vi.clearAllMocks();
      along = { state: 'on', tells: false, paired: [] };
      allows = true;
      voicePhone.set(null);
      h.ctx = { ...makeCtx('signed-in', 'root'), phone };
    });
    afterEach(() => setEInk(false));
    const tells = () => screen.findByRole<HTMLInputElement>('checkbox', { name: 'Let my e-reader follow along' });

    it('the phone asks for the permission when it is turned on, and not before', async () => {
      along.state = 'not-allowed';
      render(SettingsScreen);
      const box = await tells();
      expect(box.checked).toBe(false);
      expect(phone.allow).not.toHaveBeenCalled();
      await fireEvent.click(box);
      await vi.waitFor(() => expect(phone.setTells).toHaveBeenCalledWith(true));
      expect(phone.allow).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(box.checked).toBe(true));
      await fireEvent.click(box);
      await vi.waitFor(() => expect(phone.setTells).toHaveBeenLastCalledWith(false));
    });

    it('refused, it stays off and says where to allow it', async () => {
      along.state = 'not-allowed';
      allows = false;
      render(SettingsScreen);
      const box = await tells();
      await fireEvent.click(box);
      await fireEvent.click(await screen.findByRole('button', { name: 'App settings' }));
      expect(phone.openSettings).toHaveBeenCalledWith('app');
      await vi.waitFor(() => expect(box.checked).toBe(false));
      expect(phone.setTells).not.toHaveBeenCalled();
    });

    it('the e-reader chooses among its paired devices', async () => {
      setEInk(true);
      along.paired = [{ address: '1', name: 'Buds' }, { address: '2', name: 'Galaxy' }];
      render(SettingsScreen);
      const choice = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Follow my phone' });
      expect([...choice.options].map((o) => o.text)).toEqual(['Off', 'Buds', 'Galaxy']);
      await fireEvent.change(choice, { target: { value: '2' } });
      expect(JSON.parse(localStorage.getItem('bard-voice-phone')!)).toEqual({ address: '2', name: 'Galaxy' });
      along.paired = [];
      await fireEvent(document, new Event('visibilitychange'));
      expect(await screen.findByText('This phone is no longer paired with this device.')).toBeTruthy();
      expect(choice.value).toBe('2');
      await fireEvent.change(choice, { target: { value: '' } });
      expect(await screen.findByText('Pair your phone with this device first.')).toBeTruthy();
      await fireEvent.click(screen.getByRole('button', { name: 'Bluetooth settings' }));
      expect(phone.openSettings).toHaveBeenCalledWith('bluetooth');
    });

    it('a device without Bluetooth has none of it', async () => {
      along.state = 'none';
      render(SettingsScreen);
      await vi.waitFor(() => expect(phone.look).toHaveBeenCalled());
      expect(screen.queryByText(/e-reader follow/)).toBeNull();
    });
  });

  it('says nothing of a sound wave or an iPhone', () => {
    h.ctx = makeCtx('signed-in', 'root');
    const { container } = render(SettingsScreen);
    expect(container.textContent).not.toMatch(/wave|iPhone/i);
    expect(screen.getByRole('checkbox', { name: 'Animated player' })).toBeTruthy();
  });

  it('on the web there are no such switches', () => {
    platformHas.set(WEB_FEATURES);
    h.ctx = makeCtx('signed-in', 'root');
    const { container } = render(SettingsScreen);
    expect(screen.queryByRole('checkbox', { name: /headphones|call|Wi-Fi|shake/i })).toBeNull();
    expect(container.textContent).toMatch(/Google key/);
  });
});
