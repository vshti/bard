// @vitest-environment jsdom
/** Plan 6.4: the maps and PDFs of an audiobook, beside the player or over it. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExtraError } from '../../src/app/extras';
import type { Extra } from '../../src/core/types';
import type { PdfPages } from '../../src/platform/types';
import MapsPanel from '../../src/ui/components/player/MapsPanel.svelte';

const h = vi.hoisted(() => ({
  ctx: { extras: { open: vi.fn() }, readPdf: undefined as unknown, controller: { togglePlay: vi.fn(async () => {}) } },
}));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

const map: Extra = { fileId: 'map', name: 'The map', kind: 'picture', size: 3, version: '1' };
const pdf: Extra = { fileId: 'pdf', name: 'Booklet', kind: 'pdf', size: 3, version: '1' };
const viewer = (has: boolean) => Object.defineProperty(navigator, 'pdfViewerEnabled', { value: has, configurable: true });
let urls: string[] = [];
const show = (extras: Extra[]) => {
  const onClose = vi.fn();
  return { ...render(MapsPanel, { extras, playing: true, onClose }), onClose };
};

beforeEach(() => {
  urls = [];
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:${++n}`;
    urls.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void (urls = urls.filter((u) => u !== url)));
  h.ctx.extras.open = vi.fn(async (e: Extra) => new Blob([e.fileId]));
  h.ctx.readPdf = undefined;
  viewer(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('shows the first, then the one that is chosen, and keeps nothing once it is closed', async () => {
  const { container, unmount } = show([map, pdf]);
  expect(await screen.findByRole('img', { name: 'The map' })).toHaveAttribute('src', 'blob:1');
  await fireEvent.click(screen.getByRole('button', { name: 'Booklet' }));
  await waitFor(() => expect(container.querySelector('iframe')?.getAttribute('src')).toMatch(/^blob:2#/));
  expect(screen.getByRole('link', { name: 'Open in Google Drive' })).toHaveAttribute('href', 'https://drive.google.com/file/d/pdf/view');
  unmount();
  expect(urls).toEqual([]);
});

it('draws the pages of a PDF where the platform does that', async () => {
  const doc = { count: 2, page: vi.fn(async () => new Blob(['p'])), close: vi.fn() } satisfies PdfPages;
  h.ctx.readPdf = vi.fn(async () => doc);
  const { unmount } = show([pdf]);
  await screen.findByText('Page 1 of 2');
  expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
  await fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await screen.findByText('Page 2 of 2');
  await waitFor(() => expect(doc.page).toHaveBeenLastCalledWith(1, 2000));
  await screen.findByRole('img');
  unmount();
  expect(doc.close).toHaveBeenCalledOnce();
});

it('without a connection it says so, and tries again', async () => {
  h.ctx.extras.open = vi.fn().mockRejectedValueOnce(new ExtraError('offline')).mockResolvedValue(new Blob(['x']));
  show([map]);
  await fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  await screen.findByRole('img', { name: 'The map' });
});

it('a browser that shows no PDF gets the way to Drive, and loads nothing', () => {
  viewer(false);
  show([pdf]);
  expect(screen.getByText("This browser can't show a PDF here.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open in Google Drive' })).toBeInTheDocument();
  expect(h.ctx.extras.open).not.toHaveBeenCalled();
});

it('over the player it has a Pause, and Escape closes it', async () => {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (media) => ({ matches: false, media, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
  );
  const { onClose } = show([map]);
  await fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(h.ctx.controller.togglePlay).toHaveBeenCalledOnce();
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledOnce();
});
