import type { SystemBarsOver } from '../types';

/** The device may change them a moment after they were asked for. */
export const LOOK_AFTER_MS = [150, 1000, 3000];

/**
 * Android's signs (clock, battery) over a dark page are to be light, and the other way round. A Boox sets them dark
 * again by itself for each app that it optimizes, black on black in the end. So this looks at what they became, and
 * where they can't be told from the page, a class on `<html>` puts a strip behind them.
 */
export function createBarsOver(ask: (dark: boolean) => Promise<void>, areSignsDark: () => Promise<boolean>): SystemBarsOver {
  let page: boolean | null = null;
  let timers: ReturnType<typeof setTimeout>[] = [];

  async function look(): Promise<void> {
    const signs = await areSignsDark().catch(() => null);
    if (signs === null || page === null) return;
    const { classList } = document.documentElement;
    classList.toggle('bars-on-white', signs && page);
    classList.toggle('bars-on-black', !signs && !page);
  }
  function lookSoon(): void {
    timers.forEach(clearTimeout);
    timers = LOOK_AFTER_MS.map((ms) => setTimeout(() => void look(), ms));
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && page !== null) lookSoon();
  });

  return (dark) => {
    page = dark;
    void ask(dark).catch(() => {});
    lookSoon();
  };
}
