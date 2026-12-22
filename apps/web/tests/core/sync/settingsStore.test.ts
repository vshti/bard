/**
 * Settings + overrides helpers (plan Task 8 via Addendum A7, shape from A14).
 */
import { expect, test } from 'vitest';
import {
  DEFAULT_SETTINGS,
  loadOverrides,
  loadSettings,
  saveOverrides,
  saveSettings,
  type Settings,
} from '../../../src/core/sync/settingsStore';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';

class MemoryAppDataStore implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  private counter = 0;
  async get(name: string): Promise<{ text: string; version: string } | null> {
    return this.files.get(name) ?? null;
  }
  async put(name: string, text: string): Promise<{ version: string }> {
    const version = new Date(1_700_000_000_000 + ++this.counter * 1000).toISOString();
    this.files.set(name, { text, version });
    return { version };
  }
  async del(name: string): Promise<void> {
    this.files.delete(name);
  }
  async list(prefix: string): Promise<Array<{ name: string; version: string }>> {
    return [...this.files.entries()]
      .filter(([name]) => name.startsWith(prefix))
      .map(([name, file]) => ({ name, version: file.version }));
  }
}

test('loadSettings falls back to DEFAULT_SETTINGS when the file is missing or corrupt', async () => {
  const remote = new MemoryAppDataStore();
  expect(await loadSettings(remote)).toEqual(DEFAULT_SETTINGS);
  remote.files.set('settings.json', { text: '{not json', version: 'v1' });
  expect(await loadSettings(remote)).toEqual(DEFAULT_SETTINGS);
  expect(DEFAULT_SETTINGS).toMatchObject({
    schemaVersion: 1,
    skipBackMs: 15_000,
    skipForwardMs: 30_000,
    autoDeleteFinished: false,
    skipSilence: false,
    volumeBoost: false,
  });
  expect(DEFAULT_SETTINGS.libraryRootId).toBeUndefined();
});

test('saveSettings then loadSettings round-trips; the second save wins outright', async () => {
  const remote = new MemoryAppDataStore();
  const first: Settings = { ...DEFAULT_SETTINGS, skipForwardMs: 45_000, libraryRootId: 'root-1' };
  await saveSettings(remote, first);
  expect(JSON.parse(remote.files.get('settings.json')!.text).schemaVersion).toBe(1);
  expect(await loadSettings(remote)).toEqual(first);

  const second: Settings = { ...DEFAULT_SETTINGS, skipBackMs: 5_000 };
  await saveSettings(remote, second);
  expect(await loadSettings(remote)).toEqual(second); // last-write-wins, no merge
});

test('loadSettings fills fields missing from an older file with defaults', async () => {
  const remote = new MemoryAppDataStore();
  remote.files.set('settings.json', {
    text: JSON.stringify({ schemaVersion: 1, skipForwardMs: 30_000 }),
    version: 'v1',
  });
  const loaded = await loadSettings(remote);
  expect(loaded.skipForwardMs).toBe(30_000);
  expect(loaded.skipBackMs).toBe(DEFAULT_SETTINGS.skipBackMs);
});

test('loadOverrides defaults to empty split/merge', async () => {
  const remote = new MemoryAppDataStore();
  expect(await loadOverrides(remote)).toEqual({ schemaVersion: 1, split: [], merge: [] });
});

test('saveOverrides re-reads the remote before applying the mutator', async () => {
  const remote = new MemoryAppDataStore();
  remote.files.set('overrides.json', {
    text: JSON.stringify({ schemaVersion: 1, split: ['book-a'], merge: [] }),
    version: 'v1',
  });
  await saveOverrides(remote, (o) => {
    o.split.push('book-b');
  });
  expect(JSON.parse(remote.files.get('overrides.json')!.text)).toEqual({
    schemaVersion: 1,
    split: ['book-a', 'book-b'],
    merge: [],
  });
});
// ---- plan 1.1 Task 9 (#24): read errors are not "no file" ----------------------

class FailingStore extends MemoryAppDataStore {
  override async get(): Promise<{ text: string; version: string } | null> {
    throw new TypeError('Failed to fetch');
  }
}

test('loadSettings rethrows on network error (only a missing file means defaults)', async () => {
  await expect(loadSettings(new FailingStore())).rejects.toThrow('Failed to fetch');
});

test('loadOverrides rethrows on network error', async () => {
  await expect(loadOverrides(new FailingStore())).rejects.toThrow('Failed to fetch');
});

test('saveOverrides rethrows on network error', async () => {
  const remote = new FailingStore();
  await remote.put('overrides.json', JSON.stringify({ schemaVersion: 1, split: ['keep-me'], merge: [] }));
  await expect(saveOverrides(remote, (o) => o.merge.push('x'))).rejects.toThrow('Failed to fetch');
  // Nothing was written over the real file.
  expect(JSON.parse(remote.files.get('overrides.json')!.text).split).toEqual(['keep-me']);
});
