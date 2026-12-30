// @vitest-environment jsdom
/**
 * Task 17: Settings screen + settings.json persistence + the expired-session
 * banner (plan Task 17, Step 1):
 *
 * - changing skip-forward to 45 s persists to `settings.json` and the
 *   player's button label updates;
 * - skip-silence / volume-boost toggles render with the iOS note and persist;
 * - the Advanced section's sign-out / credentials actions drive auth;
 * - `authState='expired'` renders the "Sign in again" banner app-wide and
 *   keeps the library visible.
 */
import { withServices } from '../fakes/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { get, readable } from 'svelte/store';

import type { Book, Library, Settings } from '../../src/ui/stores/app';
import {
  DEFAULT_SETTINGS,
  authState,
  controllerState,
  indexEntries,
  library,
  openResult,
  progressByBook,
  coverUrls,
  downloadedIds,
  settings,
  STREAMING_UNAVAILABLE_MESSAGE,
  streamingAvailable,
} from '../../src/ui/stores/app';
import type { AppDataStore } from '../../src/core/sync/syncEngine';
import SettingsScreen from '../../src/ui/screens/Settings.svelte';
import { playerBackground } from '../../src/ui/stores/playerPrefs';
import PlayerScreen from '../../src/ui/screens/Player.svelte';
import App from '../../src/App.svelte';

// ---------------------------------------------------------------- app mock

const h = vi.hoisted(() => ({ ctx: null as unknown, wrap: (c: unknown) => c }));
h.wrap = withServices;

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, startApp: vi.fn(async () => {}), getAppContext: () => h.wrap(h.ctx) };
});

// ---------------------------------------------------------------- helpers

function memStore() {
  const map = new Map<string, unknown>();
  return {
    async get<T>(key: string): Promise<T | undefined> {
      return map.get(key) as T | undefined;
    },
    async set<T>(key: string, v: T): Promise<void> {
      map.set(key, v);
    },
    async del(key: string): Promise<void> {
      map.delete(key);
    },
    async keys(prefix: string): Promise<string[]> {
      return [...map.keys()].filter((k) => k.startsWith(prefix));
    },
  };
}

function fakeRemote(files: Record<string, { text: string; version: string }>): AppDataStore {
  return {
    async get(name: string) {
      return files[name] ?? null;
    },
    async put(name: string, text: string) {
      files[name] = { text, version: `v${Object.keys(files).length}` };
      return { version: files[name]!.version };
    },
    async del(name: string) {
      delete files[name];
    },
    async list(prefix: string) {
      return Object.entries(files)
        .filter(([name]) => name.startsWith(prefix))
        .map(([name, f]) => ({ name, version: f.version }));
    },
  };
}

function makeSettingsCtx(remote: AppDataStore) {
  const local = memStore();
  return {
    local,
    remote,
    auth: {
      signOut: vi.fn(async () => {}),
      state: () => 'signed-in',
    },
    /** Mirrors the real ctx.persistSettings: store update + settings.json write. */
    persistSettings: async (next: Settings): Promise<void> => {
      settings.set(next);
      await remote.put('settings.json', JSON.stringify(next));
    },
  };
}

function makePlayerCtx() {
  return {
    controller: {
      canSetVolume: true,
      togglePlay: vi.fn(async () => {}),
      skip: vi.fn(async () => {}),
      seekBook: vi.fn(async () => {}),
      applyPosition: vi.fn(async () => {}),
      setSpeed: vi.fn(),
      setSleepTimer: vi.fn(),
      nextChapter: vi.fn(async () => {}),
      previousChapter: vi.fn(async () => {}),
      markFinished: vi.fn(async () => {}),
      saveNow: vi.fn(async () => {}),
      setVisualizer: vi.fn(),
      readFrequency: vi.fn((into: Uint8Array) => {
        into.fill(0);
        return 44100;
      }),
    },
    sync: {
      loadBookmarks: vi.fn(async () => []),
      saveBookmarks: vi.fn(async () => {}),
      resolve: vi.fn(async () => {}),
    },
    downloads: {
      download: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
    },
  };
}

// ---------------------------------------------------------------- fixtures

const WOK: Book = {
  id: 'wok',
  kind: 'folder',
  title: 'The Way of Kings',
  parts: [{ fileId: 'f-wok', name: 'The Way of Kings.m4b', ext: 'm4b', size: 2_200_000_000 }],
  seriesId: 'stormlight',
  seriesIndex: 1,
  sidecars: {},
};

function fixtureLibrary(): Library {
  return {
    rootId: 'root-1',
    books: { wok: WOK },
    series: {
      stormlight: {
        id: 'stormlight',
        title: 'Stormlight Archive',
        parentSeriesId: null,
        bookIds: ['wok'],
        childSeriesIds: [],
      },
    },
    top: [{ type: 'series', id: 'stormlight' }],
  };
}

function seedPlayer(): void {
  library.set(fixtureLibrary());
  indexEntries.set({});
  progressByBook.set({});
  downloadedIds.set(new Set());
  coverUrls.set({});
  openResult.set(null);
  controllerState.set({
    bookId: 'wok',
    bookMs: 10_000,
    totalMs: 90_000,
    chapterIndex: 0,
    playing: false,
    speed: 1,
    sleepRemainingMs: null,
    awaitingDecision: false,
  });
}

// ---------------------------------------------------------------- setup

beforeEach(() => {
  window.location.hash = '';
  library.set({ rootId: '', books: {}, series: {}, top: [] });
  indexEntries.set({});
  progressByBook.set({});
  downloadedIds.set(new Set());
  coverUrls.set({});
  openResult.set(null);
  settings.set({ ...DEFAULT_SETTINGS });
  authState.set('signed-in');
  controllerState.set(null);
  h.ctx = null;
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  h.ctx = null;
});

// ---------------------------------------------------------------- tests

describe('Settings screen (plan 1.2 Task 13, M9)', () => {
  it('device name saves', async () => {
    const renameDevice = vi.fn(async (name: string) => ({ id: 'd1', name }));
    h.ctx = { ...makeSettingsCtx(fakeRemote({})), device: { id: 'd1', name: 'Windows' }, services: { renameDevice } };
    render(SettingsScreen);
    const field = screen.getByLabelText('Device name') as HTMLInputElement;
    expect(field.value).toBe('Windows');
    await fireEvent.input(field, { target: { value: 'Study PC' } });
    await fireEvent.change(field, { target: { value: 'Study PC' } });
    expect(renameDevice).toHaveBeenCalledWith('Study PC');
  });

  it('says what the device name is for', () => {
    h.ctx = { ...makeSettingsCtx(fakeRemote({})), device: { id: 'd1', name: 'Windows' } };
    render(SettingsScreen);
    expect(screen.getByText('Your other devices show this name when you last listened here.')).toBeInTheDocument();
  });

  it('skip value select persists on change', async () => {
    const files: Record<string, { text: string; version: string }> = {};
    h.ctx = makeSettingsCtx(fakeRemote(files));
    render(SettingsScreen);
    const select = screen.getByLabelText('Skip forward') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['5', '10', '15', '30', '45', '60']);
    await fireEvent.change(select, { target: { value: '45' } });
    await vi.waitFor(() => {
      const saved = JSON.parse(files['settings.json']!.text) as Partial<Settings>;
      expect(saved.skipForwardMs).toBe(45_000);
    });
  });

  it('Continue from my last position is on by default and saves (plan 1.5 Task 3)', async () => {
    const files: Record<string, { text: string; version: string }> = {};
    h.ctx = makeSettingsCtx(fakeRemote(files));
    render(SettingsScreen);
    const box = screen.getByRole('checkbox', { name: 'Continue from my last position' });
    expect(box).toBeChecked();
    expect(box).toHaveAccessibleDescription(
      'Bard picks up where you last listened, on any device. Turn this off to be asked first.',
    );
    await fireEvent.click(box);
    await vi.waitFor(() => {
      const saved = JSON.parse(files['settings.json']!.text) as Partial<Settings>;
      expect(saved.followLastPosition).toBe(false);
    });
    expect(get(settings).followLastPosition).toBe(false);
  });

  it('sign out asks first', async () => {
    const ctx = makeSettingsCtx(fakeRemote({}));
    h.ctx = ctx;
    render(SettingsScreen);
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(ctx.auth.signOut).not.toHaveBeenCalled();
  });

  it('sign out first gets the place back from the phone, and goes on when that fails (plan 3.1)', async () => {
    const steps: string[] = [];
    const ctx = makeSettingsCtx(fakeRemote({}));
    ctx.auth.signOut.mockImplementation(async () => void steps.push('signed out'));
    const beforeSignOut = async (): Promise<void> => {
      steps.push('place');
      throw new Error('no answer');
    };
    h.ctx = { ...ctx, handover: { beforeSignOut } };
    render(SettingsScreen);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await vi.waitFor(() => expect(steps).toEqual(['place', 'signed out']));
  });

  it('sign out forgets the keys for Gemini and Claude too, and goes on when that fails (plan 8)', async () => {
    const steps: string[] = [];
    const ctx = makeSettingsCtx(fakeRemote({}));
    ctx.auth.signOut.mockImplementation(async () => void steps.push('signed out'));
    const forgetKeys = async (): Promise<void> => {
      steps.push('key');
      throw new Error('disk');
    };
    h.ctx = { ...ctx, explain: { hasKey: readable(true), keys: readable({ gemini: true, claude: false }), provider: readable('gemini'), forgetKeys } };
    render(SettingsScreen);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await vi.waitFor(() => expect(steps).toEqual(['key', 'signed out']));
  });

  it('rows show the folder, or how many there are, and the end of the client id', async () => {
    const root = (name: string) => ({ id: name, name, location: null, bookIds: [] });
    library.set({ rootId: 'r', roots: [root('Audiobooks')], books: {}, series: {}, top: [] });
    const ctx = { ...makeSettingsCtx(fakeRemote({})) };
    (ctx.auth as Record<string, unknown>).clientIdSuffix = async () => 'w3xq';
    h.ctx = ctx;
    render(SettingsScreen);
    expect(screen.getByRole('button', { name: 'Library folders: Audiobooks' })).toBeInTheDocument();
    library.update((l) => ({ ...l, roots: [root('Audiobooks'), root('Ebooks')] }));
    expect(await screen.findByRole('button', { name: 'Library folders: 2' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Google key: …w3xq' })).toBeInTheDocument();
  });
});

describe('Settings screen', () => {
  it('Player background offers three looks and saves on this device (plan 1.4 Task 5)', async () => {
    render(SettingsScreen);
    const select = screen.getByRole('combobox', { name: 'Player background' });
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Cover colours', 'Darker cover colours', 'Minimal dark',
    ]);
    expect(select).toHaveValue('cover');
    await fireEvent.change(select, { target: { value: 'cover-dark' } });
    expect(get(playerBackground)).toBe('cover-dark');
    playerBackground.set('cover');
  });

  it('changing skip forward to 45 s persists to settings.json and the player label updates', async () => {
    const files: Record<string, { text: string; version: string }> = {};
    h.ctx = makeSettingsCtx(fakeRemote(files));
    render(SettingsScreen);

    // Plan 1.2 Task 13 (M9): skips are picked from a list, saved on change.
    const select = screen.getByLabelText('Skip forward') as HTMLSelectElement;
    await fireEvent.change(select, { target: { value: '45' } });

    await vi.waitFor(() => {
      expect(files['settings.json']).toBeDefined();
      const saved = JSON.parse(files['settings.json']!.text) as Partial<Settings>;
      expect(saved.skipForwardMs).toBe(45_000);
    });
    expect(get(settings).skipForwardMs).toBe(45_000);

    // The player's skip-forward button label follows the persisted setting.
    cleanup();
    seedPlayer();
    settings.set({ ...get(settings) });
    h.ctx = makePlayerCtx();
    render(PlayerScreen);
    expect(screen.getByLabelText('Skip forward 45 seconds')).toBeInTheDocument();
    expect(screen.getByLabelText('Skip back 15 seconds')).toBeInTheDocument();
  });

  it('skip silence and volume boost render with the iOS note and persist', async () => {
    const files: Record<string, { text: string; version: string }> = {};
    h.ctx = makeSettingsCtx(fakeRemote(files));
    render(SettingsScreen);

    expect(
      screen.getByText(/Moving background .*in the player\. Paused while the screen is locked on iPhone and iPad/),
    ).toBeInTheDocument();

    await fireEvent.click(screen.getByLabelText('Skip silence'));
    await vi.waitFor(() => {
      expect(get(settings).skipSilence).toBe(true);
      const saved = JSON.parse(files['settings.json']!.text) as Partial<Settings>;
      expect(saved.skipSilence).toBe(true);
    });

    await fireEvent.click(screen.getByLabelText('Volume boost'));
    await vi.waitFor(() => {
      expect(get(settings).volumeBoost).toBe(true);
      const saved = JSON.parse(files['settings.json']!.text) as Partial<Settings>;
      expect(saved.volumeBoost).toBe(true);
    });
  });

  it('the Advanced section drives sign-out, credentials, folder pick and cache clearing', async () => {
    const local = {
      keys: vi.fn(async () => ['progress/wok', 'library-index']),
      del: vi.fn(async () => {}),
      get: memStore().get,
      set: memStore().set,
    };
    const ctxObj = {
      ...makeSettingsCtx(fakeRemote({})),
      local,
      scanner: { clear: vi.fn(async () => {}) },
      books: { clearLooks: vi.fn() },
    };
    h.ctx = ctxObj;
    render(SettingsScreen);

    // Plan 1.2 Task 13 (M9): rows name the folder and the key; sign out asks first.
    expect(screen.getByRole('button', { name: /^Google key/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Library folders/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear cache' })).toBeInTheDocument();

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(ctxObj.auth.signOut).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(location.hash).toBe('#/setup/signin'));

    await fireEvent.click(screen.getByRole('button', { name: /^Google key/ }));
    expect(ctxObj.auth.signOut).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(location.hash).toBe('#/setup/key'));

    await fireEvent.click(screen.getByRole('button', { name: /^Library folders/ }));
    expect(location.hash).toBe('#/settings/folders');

    await fireEvent.click(screen.getByRole('button', { name: 'Clear cache' }));
    // Plan 1.2 Task 4 (M9): only the rebuildable library cache goes; progress stays.
    await vi.waitFor(() => expect(ctxObj.scanner.clear).toHaveBeenCalled());
    expect(local.del).toHaveBeenCalledWith('library-index');
    expect(local.del).not.toHaveBeenCalledWith('progress/wok');
    expect(local.keys).not.toHaveBeenCalledWith('');
  });

  it('authState expired renders the sign-in-again banner and keeps the library visible', async () => {
    // No app context: the guard no-ops and the library simply stays rendered.
    h.ctx = null;
    library.set(fixtureLibrary());
    authState.set('expired');
    location.hash = '#/';

    render(App);

    expect(await screen.findByText('Sign in again')).toBeInTheDocument();
    // The library stays rendered behind the banner (the fixture's series tile).
    expect(screen.getByText('Stormlight Archive')).toBeInTheDocument();
  });

  it('no service worker: shows the streaming-unavailable banner (plan 1.1 Task 6)', async () => {
    h.ctx = null;
    library.set(fixtureLibrary());
    authState.set('signed-in');
    streamingAvailable.set(false);
    location.hash = '#/';
    render(App);
    expect(await screen.findByText(STREAMING_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
    streamingAvailable.set(true);
  });
});
