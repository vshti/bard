/** Plan 3.1: the Android app's side of the platform. Loaded by `startApp()` in the Android builds only. */
import type { PlatformImpl } from '../../app/compose';
import type { AppContext } from '../../ui/stores/app';
import type { Nap } from '../../core/player/nap';
import type { FilePlace } from '../../core/sync/place';
import type { OutsideTaps } from '../types';
import { prepareCover } from '../web/coverImage';
import { hasPeers, webPeer } from '../web/peer';
import { IdbStore } from '../web/storage';
import { createScreenLock } from '../web/wakeLock';
import { NativeAuth } from './auth';
import { createBarsOver } from './barsOver';
import { Bard, hideBars, setBarStyle, type BardPlugin, type NativeNap, type NativeSpot } from './bridge';
import { NativeDownloads } from '../nativeDownloads';
import { createHandover } from './handover';
import { tellLockLines } from './lockLines';
import { NativeLink } from './nativeLink';
import { nativePicture } from './pictures';
import { pdfReader } from './pdf';
import { NativePlayer, readImage } from './player';
import { sharedFiles } from './shared';
import { nativeTeller } from './teller';
import { fileSaver } from './saveFile';

/** Back to the plain address, so that the start decides which screen comes. */
function startAnew(): void {
  history.replaceState(null, '', location.pathname);
  location.reload();
}

/** A place without its time in the book, which only the page can tell. */
const placeOf = ({ fileId, offsetMs }: NativeSpot): FilePlace => ({ partFileId: fileId, partOffsetMs: offsetMs, bookPositionMs: 0 });
const napOf = (nap: NativeNap | null): Nap | null =>
  nap && { bookId: nap.bookId, set: placeOf(nap.set), touched: placeOf(nap.touched), stopped: placeOf(nap.stopped) };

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
      link.on('openPlayer', ({ bookId }) => tap((on) => on.book(bookId)));
      link.on('openBook', ({ bookId }) => tap((on) => on.goOn(bookId)));
      link.on('startBook', ({ bookId }) => tap((on) => on.listen(bookId)));
      link.on('openDownloads', () => tap((on) => on.downloads()));
    }
    return link;
  };
  let onBack: (() => void) | null = null;
  type Taps = Parameters<OutsideTaps['handle']>[0];
  let onTap: Taps | null = null;
  /** A tap can start Bard, so it comes before anybody is there to act on it. The last one counts. */
  let missed: ((on: Taps) => void) | null = null;
  const tap = (act: (on: Taps) => void): void => {
    if (onTap) act(onTap);
    else missed = act;
  };
  const leaveScreen = (): void => void plugin.leaveScreen().catch(() => {});
  const maker = async (): Promise<string> => (await plugin.device()).maker;
  let auth: NativeAuth | null = null;
  return {
    createStore: () => new IdbStore(),
    geminiKey: () => ({ read: async () => (await plugin.geminiKey()).key ?? null, write: (key) => plugin.setGeminiKey({ key }) }),
    createAuth: () => (auth = new NativeAuth(plugin, restart)),
    createDownloads: () => new NativeDownloads(plugin, theLink()),
    createPlayer: () => {
      const player = new NativePlayer(theLink());
      // The native part asked for a token itself: this finds out what is wrong, and shows it.
      player.onTrouble((t) => {
        if (t === 'SignInNeeded') void auth?.getToken().catch(() => {});
      });
      return player;
    },
    usesServiceWorker: false,
    makesSquareCover: true,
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
    systemBarsOver: createBarsOver(setBarStyle, maker),
    pageKeys: {
      take: (on) => void plugin.setPageKeys({ on }).catch(() => {}),
      handle: (cb) => theLink().on('pageKey', ({ by, hold }) => cb(by, hold)),
    },
    maker,
    searchOver: (url, dark) => plugin.openPanel({ url, dark }),
    hideSystemBars: hideBars,
    screenLight: {
      now: async () => (await plugin.screenLight()).light,
      set: (light) => void plugin.setScreenLight({ light: light ?? -1 }).catch(() => {}),
    },
    nativePicture,
    readPdf: pdfReader(plugin),
    saveFile: fileSaver(plugin),
    createClips: () => ({
      async play({ source: { fileId, inside }, ...clip }) {
        if (!inside) throw new Error('only a sound inside an ebook');
        await plugin.playClip({ fileId, inside, ...clip });
      },
      stop: () => void plugin.stopClip().catch(() => {}),
    }),
    outsideTaps: {
      handle(on) {
        onTap = on;
        missed?.(on);
        missed = null;
        return () => {
          if (onTap === on) onTap = null;
        };
      },
    },
    sharedFiles: sharedFiles(plugin, theLink),
    putLastBooks: async (books) => {
      const all = books.map(async ({ bookId, title, cover }) => ({ bookId, title, base64: cover ? await readImage(cover).catch(() => null) : null }));
      await plugin.putLastBooks({ books: await Promise.all(all) });
    },
    appUpdates: {
      version: async () => (await plugin.version()).version,
      check: async () => (await plugin.checkUpdate()).version ?? null,
      async load(came) {
        const stop = theLink().on('update', ({ part }) => came(part));
        await plugin.loadUpdate().finally(stop);
      },
      install: () => plugin.installUpdate(),
    },
    phone: {
      look: () => plugin.along(),
      allow: async () => (await plugin.allowPaired()).allowed,
      setTells: (on) => plugin.setTells({ on }),
      call: (address) => plugin.callPhone({ address }),
      leave: () => plugin.leavePhone(),
      ask: async (what) => (await plugin.askPhone(what)).asked,
      onSpeech: (cb) => theLink().on('phone', ({ said }) => cb(said)),
      openSettings: (what) => plugin.openAndroid({ what }),
    },
    links: hasPeers()
      ? {
          makePeer: webPeer,
          teller: nativeTeller(plugin, theLink),
          permission: {
            isAllowed: async () => (await plugin.nearby()).allowed,
            ask: async () => (await plugin.allowNearby()).allowed,
            openSettings: () => plugin.openAndroid({ what: 'app' }),
          },
        }
      : undefined,
    addPlayButton: async () => (await plugin.addPlayButton()).added ?? null,
    naps: {
      take: async () => napOf((await plugin.takeNap()).nap),
      onBack: (cb) => theLink().on('taken', cb),
    },
    heard: {
      take: () => plugin.heard(),
      drop: (upTo) => plugin.dropHeard({ upTo }),
      onBack: (cb) => theLink().on('taken', cb),
    },
    marks: {
      take: () => plugin.marks(),
      drop: (upTo) => plugin.dropMarks({ upTo }),
      onNew: (cb) => {
        const stops = [theLink().on('taken', cb), theLink().on('marks', cb)];
        return () => stops.forEach((stop) => stop());
      },
    },
    watch: {
      look: () => plugin.watch(),
      set: (on) => plugin.setWatch({ on }),
      allow: async (code) => (await plugin.allowWatch({ code })).allowed,
      forget: () => plugin.forgetWatches(),
    },
    voiceCommands: {
      look: () => plugin.voice(),
      set: (on) => plugin.setVoice({ on }),
      learn: () => plugin.learnPress(),
      allow: async () => (await plugin.allowMicrophone()).allowed,
      openSettings: (what) => plugin.openAndroid({ what }),
    },
    createHandover: (ctx: AppContext) => {
      const handover = createHandover({ ctx, native: theLink() });
      const stop = tellLockLines(ctx, plugin);
      return {
        ...handover,
        dispose() {
          stop();
          handover.dispose();
        },
      };
    },
  };
}

export const androidPlatform: PlatformImpl = createAndroidPlatform(Bard);
