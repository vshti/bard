// @vitest-environment jsdom
/**
 * Plan 3.1 Task 11: the screens on a platform without a key of one's own, downloads, or a sound to draw. The web's
 * own are in the tests of each screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import App from '../../src/App.svelte';
import BookMenu from '../../src/ui/components/BookMenu.svelte';
import BookTile from '../../src/ui/components/BookTile.svelte';
import TabBar from '../../src/ui/components/TabBar.svelte';
import LibraryScreen from '../../src/ui/screens/Library.svelte';
import SettingsScreen from '../../src/ui/screens/Settings.svelte';
import SetupScreen from '../../src/ui/screens/Setup.svelte';
import { guardRedirect, parseRoute, setupStepFor } from '../../src/ui/router';
import { DEFAULT_SETTINGS, WEB_FEATURES, authState, library, platformHas, settings, type Book } from '../../src/ui/stores/app';
import { updateReady } from '../../src/app/serviceWorker';
import { pauseOnUnplug, resumeAfterCall } from '../../src/ui/stores/playerPrefs';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, startApp: vi.fn(async () => {}), getAppContext: () => h.ctx };
});

const ANDROID = { downloads: false, ownKey: false, wave: false, phoneSettings: true };
const WOK: Book = {
  id: 'wok', kind: 'folder', title: 'The Way of Kings', seriesId: null, seriesIndex: null, sidecars: {},
  parts: [{ fileId: 'f', name: 'a.m4b', ext: 'm4b', size: 9 }],
};

function makeCtx(state: string, rootId: string | null = null) {
  return {
    auth: { state: () => state, signIn: vi.fn(async () => {}), needsCredentials: false, clientIdSuffix: async () => null },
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
});
afterEach(() => {
  cleanup();
  platformHas.set(WEB_FEATURES);
  authState.set('no-credentials');
});

describe('the first run, with no key to enter', () => {
  it('never goes to the key step or the guide', () => {
    expect(guardRedirect('no-credentials', false, parseRoute('#/'), false)).toBe('#/setup/signin');
    expect(guardRedirect('signed-out', false, parseRoute('#/guide'), false)).toBe('#/setup/signin');
    expect(guardRedirect('signed-in', true, parseRoute('#/guide'), false)).toBe('#/');
    expect(guardRedirect('signed-in', false, parseRoute('#/'), false)).toBe('#/setup/folder');
    for (const state of ['no-credentials', 'signed-out', 'expired'] as const) {
      expect([setupStepFor(state, false, undefined, false), setupStepFor(state, false, 'key', false)]).toEqual([2, 2]);
    }
  });

  it('starts with the sign-in, says nothing of a key, and has no way back from it', async () => {
    h.ctx = makeCtx('signed-out');
    const { container } = render(SetupScreen);
    expect(await screen.findByText('Step 1 of 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Back/ })).toBeNull();
    expect(container.querySelectorAll('.steps span')).toHaveLength(3);
    expect(container.querySelectorAll('.steps .on')).toHaveLength(1);
    expect(container.textContent).not.toMatch(/key|redirect|Client ID|origin/i);
  });

  it('goes on to the folder, and back to the sign-in', async () => {
    h.ctx = makeCtx('signed-in');
    render(SetupScreen);
    expect(await screen.findByText('Step 2 of 3')).toBeTruthy();
    expect(await screen.findByRole('button', { name: /Audiobooks/ })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(await screen.findByText('Step 1 of 3')).toBeTruthy();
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
  it('there is no Downloads in the tabs or the sidebar, and its address leads home', async () => {
    const tabs = render(TabBar, { current: 'home' });
    expect(tabs.container.querySelectorAll('a')).toHaveLength(3);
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
    expect(screen.getByRole('button').getAttribute('aria-label')).not.toMatch(/stream|download/);
  });

  it('the library has no such filter', () => {
    h.ctx = makeCtx('signed-in', 'root');
    render(LibraryScreen, { mode: 'library' });
    expect(screen.queryByRole('button', { name: 'Downloaded' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Finished' })).toBeTruthy();
  });
});

describe('Settings on the phone', () => {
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

  it('says nothing of a key, a sound wave or an iPhone', () => {
    h.ctx = makeCtx('signed-in', 'root');
    const { container } = render(SettingsScreen);
    expect(container.textContent).not.toMatch(/key|wave|iPhone/i);
    expect(screen.getByRole('checkbox', { name: 'Animated player' })).toBeTruthy();
  });

  it('on the web there are no such switches', () => {
    platformHas.set(WEB_FEATURES);
    h.ctx = makeCtx('signed-in', 'root');
    const { container } = render(SettingsScreen);
    expect(screen.queryByRole('checkbox', { name: /headphones|call/ })).toBeNull();
    expect(container.textContent).toMatch(/Google key/);
  });
});
