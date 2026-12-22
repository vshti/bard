// @vitest-environment jsdom
/**
 * Task 17: Downloads screen + the delete-when-finished glue (plan Task 17,
 * Step 1):
 *
 * - the downloads screen totals the per-book sizes (and the quota);
 * - removing a download calls `downloads.remove`;
 * - the "Delete downloads when finished" toggle persists to settings.json;
 * - with the toggle on, a finished book (controller `onFinished`) removes
 *   its download — the `createAutoDelete` glue used by `bootstrap()`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { get } from 'svelte/store';

import type { Book, Library, Settings } from '../../src/ui/stores/app';
import { DEFAULT_SETTINGS, downloadStates, library, settings } from '../../src/ui/stores/app';
import type { AppDataStore } from '../../src/core/sync/syncEngine';
import { createAutoDelete } from '../../src/ui/stores/app';
import DownloadsScreen from '../../src/ui/screens/Downloads.svelte';

// ---------------------------------------------------------------- app mock

const h = vi.hoisted(() => ({ ctx: null as unknown }));

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

// ---------------------------------------------------------------- helpers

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

function fakeDownloads(overrides: Partial<{
  usage: () => Promise<{ perBook: Record<string, number>; totalBytes: number; quotaBytes: number | null }>;
  remove: (bookId: string) => Promise<void>;
}> = {}) {
  return {
    usage: vi.fn(async () => ({ perBook: {}, totalBytes: 0, quotaBytes: null })),
    remove: vi.fn(async () => {}),
    download: vi.fn(async () => {}),
    isDownloaded: vi.fn(() => false),
    status: vi.fn(() => 'idle'),
    subscribe: vi.fn(() => () => {}),
    hydrate: vi.fn(async () => {}),
    ...overrides,
  };
}

// ---------------------------------------------------------------- fixtures

const WOK: Book = {
  id: 'wok',
  kind: 'folder',
  title: 'The Way of Kings',
  parts: [{ fileId: 'f-wok', name: 'The Way of Kings.m4b', ext: 'm4b', size: 2_200_000_000 }],
  seriesId: null,
  seriesIndex: null,
  sidecars: {},
};

const WOR: Book = {
  id: 'wor',
  kind: 'file',
  title: 'Words of Radiance',
  parts: [{ fileId: 'f-wor', name: 'WOR.m4b', ext: 'm4b', size: 1_800_000_000 }],
  seriesId: null,
  seriesIndex: null,
  sidecars: {},
};

function fixtureLibrary(): Library {
  return {
    rootId: 'root-1',
    books: { wok: WOK, wor: WOR },
    series: {},
    top: [
      { type: 'book', id: 'wok' },
      { type: 'book', id: 'wor' },
    ],
  };
}

// ---------------------------------------------------------------- setup

beforeEach(() => {
  window.location.hash = '';
  library.set({ rootId: '', books: {}, series: {}, top: [] });
  settings.set({ ...DEFAULT_SETTINGS });
  h.ctx = null;
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  h.ctx = null;
});

// ---------------------------------------------------------------- tests

describe('Downloads screen in progress (plan 1.2 Task 12, H3)', () => {
  afterEach(() => downloadStates.set({}));

  it('in-progress row shows percent and Cancel calls downloads.cancel', async () => {
    library.set(fixtureLibrary());
    const cancel = vi.fn();
    h.ctx = { downloads: { ...fakeDownloads(), cancel } };
    downloadStates.set({ wok: { state: 'downloading', bytesDone: 550_000_000, bytesTotal: 2_200_000_000 } });
    render(DownloadsScreen);
    const row = (await screen.findByText('The Way of Kings')).closest('li')!;
    expect(row).toHaveTextContent('550 MB of 2.2 GB · 25%');
    await fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalledWith('wok');
  });

  it('failed download shows Retry on the Downloads screen', async () => {
    library.set(fixtureLibrary());
    const download = vi.fn(async () => {});
    h.ctx = { downloads: { ...fakeDownloads(), download } };
    downloadStates.set({ wor: { state: 'error', message: 'network' } });
    render(DownloadsScreen);
    const row = (await screen.findByText('Words of Radiance')).closest('li')!;
    expect(row).toHaveTextContent('Download failed');
    await fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));
    expect(download).toHaveBeenCalledWith(WOR);
  });

  it('on iOS it warns that Safari may clear downloads', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)');
    h.ctx = { downloads: fakeDownloads() };
    render(DownloadsScreen);
    expect(await screen.findByText('Safari may clear downloads when storage is low.')).toBeInTheDocument();
  });
});

describe('Downloads screen', () => {
  it('totals the per-book sizes and shows the quota', async () => {
    library.set(fixtureLibrary());
    h.ctx = {
      downloads: fakeDownloads({
        usage: async () => ({
          perBook: { wok: 1_500_000, wor: 500_000 },
          totalBytes: 2_000_000,
          quotaBytes: 10_000_000,
        }),
      }),
    };

    render(DownloadsScreen);

    expect(await screen.findByText('Using 2 MB of about 10 MB available')).toBeInTheDocument();
    expect(screen.getByText('The Way of Kings')).toBeInTheDocument();
    expect(screen.getByText('Words of Radiance')).toBeInTheDocument();
    expect(screen.getByText('1.5 MB')).toBeInTheDocument();
    expect(screen.getByText('500 KB')).toBeInTheDocument();
  });

  it('shows a quota-less total and an empty state without downloads', async () => {
    h.ctx = { downloads: fakeDownloads() };
    render(DownloadsScreen);
    expect(await screen.findByText(/No downloads/)).toBeInTheDocument();
    expect(screen.getByText('Using 0 B')).toBeInTheDocument();
  });

  it('removing a download calls downloads.remove and refreshes the list', async () => {
    library.set(fixtureLibrary());
    const usageResults: Array<{
      perBook: Record<string, number>;
      totalBytes: number;
      quotaBytes: number | null;
    }> = [
      { perBook: { wok: 1_500_000 }, totalBytes: 1_500_000, quotaBytes: null },
      { perBook: {}, totalBytes: 0, quotaBytes: null },
    ];
    let call = 0;
    const usage = vi.fn(async () => usageResults[Math.min(call++, usageResults.length - 1)]);
    const remove = vi.fn(async () => {});
    h.ctx = { downloads: fakeDownloads({ usage, remove }) };

    render(DownloadsScreen);
    await screen.findByText('1.5 MB');
    await fireEvent.click(screen.getByLabelText('Remove The Way of Kings'));

    expect(remove).toHaveBeenCalledWith('wok');
    await vi.waitFor(() => {
      expect(screen.queryByText('The Way of Kings')).not.toBeInTheDocument();
    });
  });

  it('toggling delete-when-finished persists autoDeleteFinished to settings.json', async () => {
    const files: Record<string, { text: string; version: string }> = {};
    h.ctx = {
      downloads: fakeDownloads(),
      persistSettings: async (next: Settings): Promise<void> => {
        settings.set(next);
        await fakeRemote(files).put('settings.json', JSON.stringify(next));
      },
    };

    render(DownloadsScreen);
    const toggle = screen.getByLabelText('Delete downloads when finished');
    await fireEvent.click(toggle);

    await vi.waitFor(() => {
      expect(get(settings).autoDeleteFinished).toBe(true);
      const saved = JSON.parse(files['settings.json']!.text) as Partial<Settings>;
      expect(saved.autoDeleteFinished).toBe(true);
    });
  });

  it('with the toggle on, a finished book removes its download; with it off it does not', async () => {
    const remove = vi.fn(async () => {});
    const onFinished = createAutoDelete({
      autoDelete: () => get(settings).autoDeleteFinished,
      remove,
    });

    settings.set({ ...DEFAULT_SETTINGS, autoDeleteFinished: true });
    onFinished('wok');
    await Promise.resolve();
    expect(remove).toHaveBeenCalledWith('wok');

    settings.set({ ...DEFAULT_SETTINGS, autoDeleteFinished: false });
    onFinished('wor');
    await Promise.resolve();
    expect(remove).not.toHaveBeenCalledWith('wor');
  });
});