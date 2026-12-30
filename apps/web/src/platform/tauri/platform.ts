/** Plan 2.1: the Windows app's side of the platform. Loaded by `startApp()` in the Windows builds only. */
import type { PlatformImpl } from '../../app/compose';
import { narrationSources, sourcesFor } from '../../ui/libraryView';
import type { Downloads } from '../types';
import { prepareCover } from '../web/coverImage';
import { IdbStore } from '../web/storage';
import { createScreenLock } from '../web/wakeLock';
import { DesktopAuth } from './auth';
import { shell as rust, type Shell } from './bridge';
import { DesktopPlayer } from './player';

/** Where the Rust part answers with the sound of books. */
const SOUND = 'https://bard.localhost/';

/** Back to the plain address, so that the start decides which screen comes. */
function startAnew(): void {
  history.replaceState(null, '', location.pathname);
  location.reload();
}

/** Until plan 2.2. */
const noDownloads: Downloads = {
  available: false,
  narration: false,
  download: () => Promise.reject(new Error('no downloads yet')),
  cancel() {},
  remove: () => Promise.resolve(),
  status: () => ({ state: 'none' }),
  subscribe: () => () => {},
  usage: () => Promise.resolve({ perBook: {}, totalBytes: 0, quotaBytes: null }),
  isDownloaded: () => false,
  hydrate: () => Promise.resolve(),
  hasPart: () => false,
};

export function createDesktopPlatform(shell: Shell, restart: () => void = startAnew): PlatformImpl {
  let player: DesktopPlayer | null = null;
  let save: (() => Promise<void>) | null = null;
  void shell
    .listen((e) => {
      if (e.type === 'media') player?.press(e);
      else void (save?.() ?? Promise.resolve()).catch(() => {}).then(() => shell.quitReady());
    })
    .catch(() => {});
  return {
    createStore: () => new IdbStore(),
    createAuth: () => new DesktopAuth(shell, restart),
    createDownloads: () => noDownloads,
    createPlayer: () => (player = new DesktopPlayer(shell)),
    usesServiceWorker: false,
    createScreenLock,
    prepareCover,
    sourcesFor: (book) => sourcesFor(book, false, SOUND),
    narrationSources: (epub, audio) => narrationSources(epub, audio, SOUND),
    desktop: {
      openSignInAgain: () => void shell.openSignInAgain().catch(() => {}),
      giveUpSignIn: () => void shell.giveUpSignIn().catch(() => {}),
      beforeQuit(cb) {
        save = cb;
        return () => {
          if (save === cb) save = null;
        };
      },
    },
  };
}

export const desktopPlatform = (): PlatformImpl => createDesktopPlatform(rust);
