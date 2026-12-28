import type { SystemBarsOver } from '../types';

/**
 * Android's signs (clock, battery) over a dark page are light, and the other way round. Not on a Boox: it sets them
 * dark by itself for the apps that it optimizes, and the app isn't told. So there they are dark always, and a class
 * on `<html>` puts a white strip behind them where the page is dark. `MainActivity` has them dark from the start.
 */
export function createBarsOver(setStyle: (dark: boolean) => Promise<void>, maker: () => Promise<string>): SystemBarsOver {
  let isBoox: Promise<boolean> | null = null;
  let latest = 0;
  return (dark) => {
    const mine = ++latest;
    isBoox ??= maker().then((m) => m.trim().toLowerCase() === 'onyx', () => false);
    void isBoox.then((boox) => {
      if (mine !== latest) return;
      document.documentElement.classList.toggle('bars-on-white', boox && dark);
      void setStyle(dark && !boox).catch(() => {});
    });
  };
}
