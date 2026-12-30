/** Plan 6.1: what stays beside the page on a large screen. One choice for all books, kept on this device. */
import type { KeyValueStore } from '../../platform/types';

export const PANEL_TABS = ['contents', 'marks', 'pinned', 'search'] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

export interface Panels {
  left: boolean;
  tab: PanelTab;
  right: boolean;
  /** Where there is room for one, it is this. */
  last: 'left' | 'right';
}
export const NO_PANELS: Panels = { left: false, tab: 'contents', right: false, last: 'left' };

/** The least each needs, with the gap around it. */
export const LEFT_PX = 328;
export const RIGHT_PX = 296;
/** Where the page can spare it, each gets so much more. */
export const MORE_PX = 36;
/** A map needs more than a list does. */
export const PINNED_PX = 440;
/** So much is left for the text. */
export const LEAST_PAGE_PX = 400;
/** An iPad held either way, and no phone. */
export const canDock = (width: number, height: number): boolean => width >= 760 && height >= 600;

/** How wide each is now; 0: it doesn't show. */
export function panelWidths(p: Panels, width: number, height: number, hasVoice: boolean): { left: number; right: number } {
  if (!canDock(width, height)) return { left: 0, right: 0 };
  let left = p.left;
  let right = p.right && hasVoice;
  if (left && right && width - LEFT_PX - RIGHT_PX < LEAST_PAGE_PX) {
    if (p.last === 'left') right = false;
    else left = false;
  }
  const spare = width - LEAST_PAGE_PX - (left ? LEFT_PX : 0) - (right ? RIGHT_PX : 0);
  const more = Math.max(0, Math.min(MORE_PX, Math.floor(spare / (left && right ? 2 : 1))));
  const rightPx = right ? RIGHT_PX + more : 0;
  const isRoomy = p.tab === 'pinned' && width - PINNED_PX - rightPx >= LEAST_PAGE_PX;
  return { left: left ? (isRoomy ? PINNED_PX : LEFT_PX + more) : 0, right: rightPx };
}

const KEY = 'reading-panels';
export async function loadPanels(local: KeyValueStore): Promise<Panels> {
  const from = await local.get<Partial<Panels>>(KEY).catch(() => undefined);
  return {
    left: from?.left === true,
    right: from?.right === true,
    tab: PANEL_TABS.find((t) => t === from?.tab) ?? NO_PANELS.tab,
    last: from?.last === 'right' ? 'right' : 'left',
  };
}
export const savePanels = (local: KeyValueStore, p: Panels): Promise<void> => local.set(KEY, { ...p });
