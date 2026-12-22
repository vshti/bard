// @vitest-environment jsdom
/**
 * Plan 1.3 Task 0: the open book's tint goes to --book-* variables, not
 * --tint-*. The app-wide --tint-* stay at their defaults (fixed Bard palette).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import { controllerState, coverUrls, downloadedIds, indexEntries, library, progressByBook } from '../../src/ui/stores/app';
import { nestedIndex, nestedLibrary, rec } from './nestedFixture';

const tint = vi.hoisted(() => ({ bookFromBlob: vi.fn(async () => {}), bookApply: vi.fn() }));
vi.mock('../../src/ui/theme/coverTint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/theme/coverTint')>();
  return { ...actual, applyBookTintFromBlob: tint.bookFromBlob, applyBookTint: tint.bookApply };
});

import TintHost from '../../src/ui/components/TintHost.svelte';

const blobs: Record<string, Blob> = {};

beforeEach(() => {
  library.set(nestedLibrary());
  indexEntries.set(nestedIndex());
  downloadedIds.set(new Set());
  progressByBook.set({ lantern: rec('lantern', 60_000) });
  blobs['blob:lantern'] = new Blob(['l']);
  blobs['blob:frost'] = new Blob(['f']);
  coverUrls.set({ lantern: 'blob:lantern', frost: 'blob:frost' });
  controllerState.set(null);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ blob: async () => blobs[url]! })));
  tint.bookFromBlob.mockClear();
  tint.bookApply.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('the open book\'s tint goes to --book-* and leaves --tint-1 at the default', async () => {
  render(TintHost);
  // Nothing open: the hero (most recent unfinished) book's cover.
  await vi.waitFor(() => expect(tint.bookFromBlob).toHaveBeenLastCalledWith(blobs['blob:lantern'], 'lantern'));
  // --tint-1 is NOT set by TintHost anymore (it uses applyBookTint, not applyTint).
  expect(document.documentElement.style.getPropertyValue('--tint-1')).toBe('');
  controllerState.set({
    bookId: 'frost',
    bookMs: 0,
    totalMs: 1,
    chapterIndex: 0,
    playing: false,
    speed: 1,
    sleepRemainingMs: null,
    awaitingDecision: false,
  });
  await vi.waitFor(() => expect(tint.bookFromBlob).toHaveBeenLastCalledWith(blobs['blob:frost'], 'frost'));
});

it('a book without a cover tints from its placeholder hue', async () => {
  coverUrls.set({});
  render(TintHost);
  await vi.waitFor(() => expect(tint.bookApply).toHaveBeenCalled());
});