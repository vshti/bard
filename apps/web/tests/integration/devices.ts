/**
 * Two-device helpers for the sync integration tests (plan 1.1 Tasks 3–4).
 *
 * The app keeps module-level singletons (stores, context), so devices run
 * one at a time: each `bootDevice` call is a fresh launch of that device,
 * with its own persistent local store (`kv`) and therefore its own device id,
 * all sharing one FakeDrive.
 */
import { get } from 'svelte/store';
import { expect } from 'vitest';
import type { ProgressRecord } from '../../src/core/sync/records';
import { IdbStore } from '../../src/platform/web/storage';
import { Timeline } from '../../src/core/timeline';
import { controllerState, indexEntries, library } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import type { FakeDrive } from './fakeDrive';
import { bootTestApp, type BootedApp, type BootOptions } from './harness';

export const CREDS = { clientId: 'test-client', clientSecret: 'test-secret' };
export const BOOK = 'f-tress';

export const tokens = () => ({
  accessToken: 'seeded-access',
  expiresAt: Date.now() + 3_600_000,
  refreshToken: 'seeded-refresh',
});

export interface Device {
  kv: IdbStore;
  name: string;
}

export function newDevice(name: string): Device {
  return { kv: new IdbStore(), name };
}

/** Plan 1.5: for the tests that expect the "which position?" prompt. */
export const ASK: Partial<BootOptions> = { settings: { followLastPosition: false } };

/** Launches `device` signed in, with the fixture library chosen and built. */
export async function bootDevice(
  drive: FakeDrive,
  device: Device,
  opts: Partial<BootOptions> = {},
): Promise<BootedApp> {
  const app = await bootTestApp({ drive, kv: device.kv, credentials: CREDS, tokens: tokens(), ...opts });
  if (!app.ctx.getRootId()) {
    await app.ctx.setRootId(ids.root);
    await app.ctx.refreshLibrary();
  }
  expect(get(library).books[BOOK]).toBeDefined();
  return app;
}

/** Opens the test book, which must resolve without a prompt, and returns its result kind. */
export async function openPlain(app: BootedApp): Promise<string> {
  const result = await app.ctx.openBook(get(library).books[BOOK]!);
  expect(['none', 'ok']).toContain(result.kind);
  return result.kind;
}

/** The test book's place at a time in the book, as a device would write it. */
export function placeAt(bookMs: number): { partFileId: string; partOffsetMs: number; bookPositionMs: number } {
  const { parts, chapters } = get(indexEntries)[BOOK]!;
  const { partIndex, offsetMs } = new Timeline(parts, chapters).locate(bookMs);
  return { partFileId: parts[partIndex]!.fileId, partOffsetMs: offsetMs, bookPositionMs: bookMs };
}

export function totalMs(): number {
  return get(controllerState)!.totalMs;
}

/** The remote progress record for the test book, as Drive holds it. */
export function remoteRecord(drive: FakeDrive): ProgressRecord | null {
  const file = drive.appData(`progress/${BOOK}.json`);
  return file ? (JSON.parse(file.text) as ProgressRecord) : null;
}
