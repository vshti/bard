/** Plan 6.1: what stays beside the page on a large screen. One choice for all books, kept on this device. */
import type { KeyValueStore } from '../../platform/types';

export const PANEL_TABS = ['contents', 'marks', 'pinned', 'search'] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

export interface Panels {
  left: boolean;
  tab: PanelTab;
  /** In px, as the reader last dragged it. A smaller window shows it narrower. */
  wide: number;
}
/** Its four tabs side by side. */
export const LEAST_PX = 300;
export const MOST_PX = 720;
export const NO_PANELS: Panels = { left: false, tab: 'contents', wide: 320 };

/** So much is left for the text. */
export const LEAST_PAGE_PX = 400;
/** An iPad held either way, and no phone. */
export const canDock = (width: number, height: number): boolean => width >= 760 && height >= 600;
export const mostPanel = (width: number): number => Math.min(MOST_PX, width - LEAST_PAGE_PX);

/** How wide it is now, whatever its tab; 0: it doesn't show. */
export const panelWidth = (p: Panels, width: number, height: number): number =>
  p.left && canDock(width, height) ? Math.max(LEAST_PX, Math.min(p.wide, mostPanel(width))) : 0;

const KEY = 'reading-panels';
export async function loadPanels(local: KeyValueStore): Promise<Panels> {
  const from = await local.get<Partial<Panels>>(KEY).catch(() => undefined);
  return {
    left: from?.left === true,
    tab: PANEL_TABS.find((t) => t === from?.tab) ?? NO_PANELS.tab,
    wide: typeof from?.wide === 'number' && from.wide >= LEAST_PX && from.wide <= MOST_PX ? from.wide : NO_PANELS.wide,
  };
}
export const savePanels = (local: KeyValueStore, p: Panels): Promise<void> => local.set(KEY, { ...p });
