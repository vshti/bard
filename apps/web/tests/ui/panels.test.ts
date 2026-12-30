/** Plan 6.1: which panels stay beside the page, how wide, and that the choice is kept. */
import { describe, expect, it } from 'vitest';
import type { KeyValueStore } from '../../src/platform/types';
import { canDock, LEAST_PAGE_PX, loadPanels, NO_PANELS, panelWidths, savePanels, type Panels } from '../../src/ui/reader/panels';

const with_ = (change: Partial<Panels>): Panels => ({ ...NO_PANELS, ...change });

describe('where there is room', () => {
  it('beside the page on an iPad either way, not on a phone', () => {
    expect([canDock(768, 1024), canDock(1024, 768), canDock(1440, 900)]).toEqual([true, true, true]);
    expect([canDock(430, 932), canDock(932, 430), canDock(674, 896)]).toEqual([false, false, false]);
  });

  it('nothing shows until it is asked for', () => {
    expect(panelWidths(NO_PANELS, 1440, 900, true)).toEqual({ left: 0, right: 0 });
  });

  it('both where the page keeps its width, else the one opened last', () => {
    const both = with_({ left: true, right: true });
    expect(panelWidths(both, 1024, 768, true)).toEqual({ left: 328, right: 296 });
    expect(panelWidths(both, 1440, 900, true)).toEqual({ left: 364, right: 332 });
    expect(panelWidths(both, 820, 1180, true)).toEqual({ left: 364, right: 0 });
    expect(panelWidths({ ...both, last: 'right' }, 820, 1180, true)).toEqual({ left: 0, right: 332 });
  });

  it('no audio for a book without a voice, and the left one shows then', () => {
    expect(panelWidths(with_({ left: true, right: true, last: 'right' }), 820, 1180, false)).toEqual({ left: 364, right: 0 });
  });

  it('pinned pages get more room, but never the page’s', () => {
    const pinned = with_({ left: true, tab: 'pinned', right: true });
    expect(panelWidths(pinned, 1280, 800, true)).toEqual({ left: 440, right: 332 });
    expect(panelWidths(pinned, 1024, 768, true)).toEqual({ left: 328, right: 296 });
    for (let width = 760; width < 2000; width += 10) {
      const { left, right } = panelWidths(pinned, width, 900, true);
      expect(width - left - right).toBeGreaterThanOrEqual(LEAST_PAGE_PX);
    }
  });
});

describe('the choice is kept on this device', () => {
  const store = (): KeyValueStore => {
    const map = new Map<string, unknown>();
    return { get: async (k: string) => map.get(k), set: async (k: string, v: unknown) => void map.set(k, v) } as unknown as KeyValueStore;
  };

  it('comes back as it was', async () => {
    const local = store();
    const mine: Panels = { left: true, tab: 'marks', right: true, last: 'right' };
    await savePanels(local, mine);
    expect(await loadPanels(local)).toEqual(mine);
  });

  it('is none at first, and with something unknown in the store', async () => {
    const local = store();
    expect(await loadPanels(local)).toEqual(NO_PANELS);
    await local.set('reading-panels', { left: 'yes', tab: 'pictures', last: 3 });
    expect(await loadPanels(local)).toEqual(NO_PANELS);
  });
});
