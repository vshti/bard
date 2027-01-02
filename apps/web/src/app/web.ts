/**
 * Web platform implementations and the production entry point (plan 1.2
 * Task 0).
 */
import { WebDownloads } from '../platform/web/downloads';
import { WebPkceAuth } from '../platform/web/auth';
import { TokenStore } from '../platform/web/tokenStore';
import { IdbStore } from '../platform/web/storage';
import { WebClips } from '../platform/web/clips';
import { WebPlayer } from '../platform/web/player';
import { prepareCover } from '../platform/web/coverImage';
import { hasPeers, webPeer } from '../platform/web/peer';
import { download } from '../platform/web/download';
import { createScreenLock } from '../platform/web/wakeLock';
import type { AppContext } from '../ui/stores/app';
import { startAppWith, type PlatformImpl } from './compose';

export const webPlatform: PlatformImpl = {
  createStore: () => new IdbStore(),
  geminiKey: () => new TokenStore().geminiKey(),
  createAuth: ({ redirectUri, fetchFn, navigate }) => new WebPkceAuth(new TokenStore(), redirectUri, fetchFn, navigate),
  createDownloads: (drive, fileSinks) => new WebDownloads(drive, fileSinks),
  createPlayer: () => new WebPlayer(),
  createClips: () => new WebClips(),
  usesServiceWorker: true,
  createScreenLock,
  prepareCover,
  saveFile: download,
  ...(hasPeers() ? { links: { makePeer: webPeer, web: true } } : {}),
};

/** Production entry point: real browser deps, `?code=` read from `location`. */
export async function startApp(): Promise<AppContext> {
  // Plan 1.2 Task 1: `vite --mode demo` boots against an in-memory Drive.
  // MODE is a build-time constant, so production drops this branch and the
  // whole `src/dev` graph with it.
  if (import.meta.env.MODE === 'demo') {
    const demo = await import('../dev/demo');
    return demo.startDemo(demo.demoOptionsFromLocation(location.search));
  }
  // Plan 3.1: the Android app. Its build has none of the web's sign-in, player or downloads.
  if (import.meta.env.MODE === 'android') {
    const { androidPlatform } = await import('../platform/capacitor/platform');
    return startAppWith({ platform: androidPlatform });
  }
  // The demo Android app, which talks to the fake Drive on the PC.
  if (import.meta.env.MODE === 'android-demo') {
    const demo = await import('../dev/androidDemo');
    return demo.startAndroidDemo();
  }
  // Plan 2.1: the Windows app, and its demo.
  if (import.meta.env.MODE === 'windows') {
    const { desktopPlatform } = await import('../platform/tauri/platform');
    return startAppWith({ platform: desktopPlatform() });
  }
  if (import.meta.env.MODE === 'windows-demo') {
    const demo = await import('../dev/desktopDemo');
    return demo.startDesktopDemo();
  }
  return startAppWith({ platform: webPlatform });
}
