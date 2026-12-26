/** Plan 3.1: the Android app's side of the platform. Loaded by `startApp()` in the Android builds only. */
import type { PlatformImpl } from '../../app/compose';
import type { AppContext } from '../../ui/stores/app';
import type { Downloads } from '../types';
import { prepareCover } from '../web/coverImage';
import { IdbStore } from '../web/storage';
import { createScreenLock } from '../web/wakeLock';
import { NativeAuth } from './auth';
import { Bard, type BardPlugin } from './bridge';
import { createHandover } from './handover';
import { NativeLink } from './nativeLink';
import { NativePlayer } from './player';

/** Books can't be kept on the phone yet. */
const noDownloads: Downloads = {
  available: false,
  download: () => Promise.reject(new Error('Downloads are not available here.')),
  cancel: () => {},
  remove: async () => {},
  status: () => ({ state: 'none' }),
  subscribe: () => () => {},
  usage: async () => ({ perBook: {}, totalBytes: 0, quotaBytes: null }),
  isDownloaded: () => false,
  hydrate: async () => {},
  hasPart: () => false,
};

/** Back to the plain address, so that the start decides which screen comes. */
function startAnew(): void {
  history.replaceState(null, '', location.pathname);
  location.reload();
}

export function createAndroidPlatform(plugin: BardPlugin, restart: () => void = startAnew): PlatformImpl {
  // One for the page, made when the app is put together: from then on native knows that the page is there.
  let link: NativeLink | null = null;
  const theLink = (): NativeLink => {
    if (!link) {
      link = new NativeLink(plugin);
      link.on('back', ({ id }) => {
        // Without an answer Bard goes to the background by itself.
        void plugin.actOnBack({ id }).then(({ act }) => act && (onBack ?? leaveScreen)(), () => {});
      });
      link.on('openPlayer', ({ bookId }) => {
        if (onTap) onTap(bookId);
        else tapped = bookId;
      });
    }
    return link;
  };
  let onBack: (() => void) | null = null;
  let onTap: ((bookId: string) => void) | null = null;
  /** The widget can start Bard, so a tap comes before anybody is there to act on it. */
  let tapped: string | null = null;
  const leaveScreen = (): void => void plugin.leaveScreen().catch(() => {});
  let auth: NativeAuth | null = null;
  return {
    createStore: () => new IdbStore(),
    createAuth: () => (auth = new NativeAuth(plugin, restart)),
    createDownloads: () => noDownloads,
    createPlayer: () => {
      const player = new NativePlayer(theLink());
      // The native part asked for a token itself: this finds out what is wrong, and shows it.
      player.onTrouble((t) => {
        if (t === 'SignInNeeded') void auth?.getToken().catch(() => {});
      });
      return player;
    },
    usesServiceWorker: false,
    createScreenLock,
    prepareCover,
    backButton: {
      handle(cb) {
        onBack = cb;
        return () => {
          if (onBack === cb) onBack = null;
        };
      },
      leaveScreen,
    },
    widgetTaps: {
      handle(cb) {
        onTap = cb;
        const missed = tapped;
        tapped = null;
        if (missed !== null) cb(missed);
        return () => {
          if (onTap === cb) onTap = null;
        };
      },
    },
    createHandover: (ctx: AppContext) => createHandover({ ctx, native: theLink() }),
  };
}

export const androidPlatform: PlatformImpl = createAndroidPlatform(Bard);
