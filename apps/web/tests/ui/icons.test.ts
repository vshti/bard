// @vitest-environment jsdom
/**
 * Plan 1.3 Task 1: the Bard icon set and its two callers — the tab bar (no
 * more emoji/Unicode glyphs) and the sidebar links (each gets an icon).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/svelte';

import type { Book, Library } from '../../src/ui/stores/app';
import {
  DEFAULT_SETTINGS,
  authState,
  controllerState,
  coverUrls,
  downloadedIds,
  indexEntries,
  library,
  openResult,
  progressByBook,
  settings,
} from '../../src/ui/stores/app';
import App from '../../src/App.svelte';
import Icon from '../../src/ui/icons/Icon.svelte';
import { ICON_NAMES } from '../../src/ui/icons/paths';

const h = vi.hoisted(() => ({ ctx: null as unknown }));

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, startApp: vi.fn(async () => {}), getAppContext: () => h.ctx };
});

const WOK: Book = {
  id: 'wok',
  kind: 'folder',
  title: 'The Way of Kings',
  parts: [{ fileId: 'f-wok', name: 'The Way of Kings.m4b', ext: 'm4b', size: 2_200_000_000 }],
  seriesId: null,
  seriesIndex: null,
  sidecars: {},
};

function fixtureLibrary(): Library {
  return { rootId: 'root-1', books: { wok: WOK }, series: {}, top: [{ type: 'book', id: 'wok' }] };
}

function makeCtx() {
  return {
    getRootId: () => 'root-1',
    controller: {
      canSetVolume: true,
      togglePlay: vi.fn(async () => {}),
      skip: vi.fn(async () => {}),
      seekBook: vi.fn(async () => {}),
      setSpeed: vi.fn(),
      setSleepTimer: vi.fn(),
      setVolume: vi.fn(),
      nextChapter: vi.fn(async () => {}),
      previousChapter: vi.fn(async () => {}),
    },
  };
}

function setWidth(wide: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('min-width: 900px') ? wide : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const realMatchMedia = window.matchMedia;

beforeEach(() => {
  library.set(fixtureLibrary());
  indexEntries.set({});
  progressByBook.set({});
  downloadedIds.set(new Set());
  coverUrls.set({});
  openResult.set(null);
  settings.set({ ...DEFAULT_SETTINGS });
  authState.set('signed-in');
  controllerState.set(null);
  location.hash = '#/library';
});

afterEach(() => {
  cleanup();
  window.matchMedia = realMatchMedia;
  h.ctx = null;
});

describe('Icon', () => {
  it('every IconName renders one svg with viewBox 0 0 24 24 and at least one path', () => {
    for (const name of ICON_NAMES) {
      const { container } = render(Icon, { name });
      const svgs = container.querySelectorAll('svg');
      expect(svgs.length, `${name}: exactly one svg`).toBe(1);
      const svg = svgs[0]!;
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg.getAttribute('fill')).toBe('none');
      expect(svg.getAttribute('stroke')).toBe('currentColor');
      expect(svg.querySelectorAll('path').length, `${name}: at least one path`).toBeGreaterThan(0);
      cleanup();
    }
  });

  it('an icon without a label is aria-hidden; with a label it is an image', () => {
    const { container: hidden } = render(Icon, { name: 'home' });
    expect(hidden.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');

    const { container: labelled } = render(Icon, { name: 'home', label: 'Home' });
    const svg = labelled.querySelector('svg')!;
    expect(svg).not.toHaveAttribute('aria-hidden');
    expect(svg).toHaveAttribute('role', 'img');
    expect(svg).toHaveAttribute('aria-label', 'Home');
  });

  it('back and forward draw their seconds as small text inside the arrow', () => {
    const { container } = render(Icon, { name: 'back', seconds: 15 });
    expect(container.querySelector('svg text')).not.toBeNull();
    expect(container.querySelector('svg text')!.textContent).toBe('15');

    const { container: fwd } = render(Icon, { name: 'forward', seconds: 30 });
    expect(fwd.querySelector('svg text')!.textContent).toBe('30');
  });
});

describe('tab bar (plan 1.3 Task 1)', () => {
  it('the tab bar shows icons, not emoji or Unicode glyphs', async () => {
    setWidth(false);
    h.ctx = makeCtx();
    render(App);
    const tabs = await screen.findByRole('navigation', { name: 'Tabs' });
    // Labels stay; the glyph characters are gone.
    expect(within(tabs).getByRole('link', { name: /Home/ })).toBeInTheDocument();
    expect(tabs.textContent).not.toMatch(/[⌂▦⬇⚙]/);
    // Every tab now carries an icon svg.
    const links = within(tabs).getAllByRole('link');
    expect(links.length).toBe(5);
    for (const link of links) {
      expect(link.querySelector('svg')).not.toBeNull();
    }
  });
});

describe('sidebar (plan 1.3 Task 1)', () => {
  it('sidebar links have an icon', async () => {
    setWidth(true);
    h.ctx = makeCtx();
    render(App);
    const sidebar = await screen.findByRole('navigation', { name: 'Main' });
    const links = within(sidebar).getAllByRole('link');
    expect(links.length).toBe(7); // home, library, series, statistics, downloads, finished, settings
    for (const link of links) {
      expect(link.querySelector('svg')).not.toBeNull();
    }
  });
});