/** Plan 6.1: which panels stay beside the page, how wide, and that the choice is kept. */
import { describe, expect, it } from 'vitest';
import type { KeyValueStore } from '../../src/platform/types';
import { canDock, LEAST_PAGE_PX, loadPanels, NO_PANELS, PANEL_TABS, panelWidth, savePanels, type Panels } from '../../src/ui/reader/panels';

const with_ = (change: Partial<Panels>): Panels => ({ ...NO_PANELS, ...change });

describe('where there is room', () => {
  it('beside the page on an iPad either way, not on a phone', () => {
    expect([canDock(768, 1024), canDock(1024, 768), canDock(1440, 900)]).toEqual([true, true, true]);
    expect([canDock(430, 932), canDock(932, 430), canDock(674, 896)]).toEqual([false, false, false]);
  });

  it('nothing shows until it is asked for', () => {
    expect(panelWidth(NO_PANELS, 1440, 900)).toBe(0);
    expect(panelWidth(with_({ left: true }), 430, 932)).toBe(0);
  });

  it('as wide with one tab as with another', () => {
    expect(PANEL_TABS.map((tab) => panelWidth(with_({ left: true, tab }), 1440, 900))).toEqual([320, 320, 320, 320]);
  });

  it('as wide as it was dragged, while the page keeps its own width', () => {
    const wide = with_({ left: true, wide: 640 });
    expect(panelWidth(wide, 1440, 900)).toBe(640);
    expect(panelWidth(wide, 820, 1180)).toBe(420);
    for (let width = 760; width < 2000; width += 10) expect(width - panelWidth(wide, width, 900)).toBeGreaterThanOrEqual(LEAST_PAGE_PX);
  });
});

describe('the choice is kept on this device', () => {
  const store = (): KeyValueStore => {
    const map = new Map<string, unknown>();
    return { get: async (k: string) => map.get(k), set: async (k: string, v: unknown) => void map.set(k, v) } as unknown as KeyValueStore;
  };

  it('comes back as it was', async () => {
    const local = store();
    const mine: Panels = { left: true, tab: 'marks', wide: 444 };
    await savePanels(local, mine);
    expect(await loadPanels(local)).toEqual(mine);
  });

  it('is none at first, and with something unknown in the store', async () => {
    const local = store();
    expect(await loadPanels(local)).toEqual(NO_PANELS);
    await local.set('reading-panels', { left: 'yes', tab: 'pictures', wide: 5000 });
    expect(await loadPanels(local)).toEqual(NO_PANELS);
  });
});
