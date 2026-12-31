/** Plan 2.1: the Windows app's side of the platform. Loaded by `startApp()` in the Windows builds only. */
import type { PlatformImpl } from '../../app/compose';
import type { SleepTimer } from '../../core/player/rules';
import { narrationSources, sourcesFor } from '../../ui/libraryView';
import type { NativeLink } from '../capacitor/nativeLink';
import { NativeDownloads } from '../nativeDownloads';
import { prepareCover } from '../web/coverImage';
import { IdbStore } from '../web/storage';
import { createScreenLock } from '../web/wakeLock';
import { DesktopAuth } from './auth';
import { scribe, shell as rust, type Shell, type ShellEvent } from './bridge';
import { WebClips } from '../web/clips';
import { DesktopPlayer } from './player';
import { serveTray } from './tray/line';

/** Where the Rust part answers with the sound of books. */
const SOUND = 'https://bard.localhost/';

/** Back to the plain address, so that the start decides which screen comes. */
function startAnew(): void {
  history.replaceState(null, '', location.pathname);
  location.reload();
}

type Heard = Extract<ShellEvent, { type: 'download' }>;

/** Plan 2.2: the Rust part makes them, by the same words as Android's native part. */
class DesktopDownloads extends NativeDownloads {
  constructor(private readonly shell: Shell, hear: (cb: (e: Heard) => void) => void) {
    super(
      {
        download: ({ bookId, parts }) =>
          shell.download({ bookId, parts: parts.map(({ fileId, size, md5, modified }) => ({ fileId, size, md5: md5 ?? null, modified: modified ?? null })) }),
        cancelDownload: ({ bookId }) => shell.removeDownload(bookId),
        removeDownload: ({ bookId }) => shell.removeDownload(bookId),
        downloads: () => shell.downloads(),
        setDownloads: () => Promise.resolve(), // a PC knows no "only on Wi-Fi"
      },
      // The page hears of everything also while nobody sees it, so it never has to ask again.
      { on: ((type: string, cb: (e: Heard) => void) => (type === 'download' && hear(cb), () => {})) as NativeLink['on'] },
    );
  }
  online(): void {
    void this.shell.online().catch(() => {});
  }
}

/** Plan 5, part 2: Hardcover lets no page of another site have its pictures as data. The app itself may ask for them. */
function nativePicture(shell: Shell): typeof fetch {
  return async (input, init) => {
    init?.signal?.throwIfAborted();
    const answer = await shell.picture(String(input)).then(
      (bytes) => new Response(bytes, { headers: { 'Content-Type': 'image/*' } }),
      (status: unknown) => {
        if (typeof status !== 'number' || status < 400) throw new TypeError('Failed to fetch');
        return new Response(null, { status });
      },
    );
    init?.signal?.throwIfAborted();
    return answer;
  };
}

export function createDesktopPlatform(shell: Shell, restart: () => void = startAnew): PlatformImpl {
  let player: DesktopPlayer | null = null;
  let loads: ((e: Heard) => void) | null = null;
  let save: (() => Promise<void>) | null = null;
  let maximized = false;
  let sleep: ((timer: SleepTimer) => void) | null = null;
  let shape: ((maximized: boolean) => void) | null = null;
  void shell
    .listen((e) => {
      if (e.type === 'media') player?.press(e);
      else if (e.type === 'download') loads?.(e);
      else if (e.type === 'sleep') sleep?.(e.timer);
      else if (e.type === 'window') shape?.((maximized = e.maximized));
      else void (save?.() ?? Promise.resolve()).catch(() => {}).then(() => shell.quitReady());
    })
    .catch(() => {});
  return {
    createStore: () => new IdbStore(),
    geminiKey: () => ({ read: () => shell.geminiKey(), write: (key) => shell.setGeminiKey(key) }),
    createAuth: () => new DesktopAuth(shell, restart),
    createDownloads: () => new DesktopDownloads(shell, (cb) => (loads = cb)),
    createPlayer: () => (player = new DesktopPlayer(shell)),
    createClips: () => new WebClips(),
    usesServiceWorker: false,
    createScreenLock,
    prepareCover,
    nativePicture: nativePicture(shell),
    saveFile: async (name, file) => shell.saveFile(name, new Uint8Array(await file.arrayBuffer())),
    systemBarsOver: (dark) => document.documentElement.classList.toggle('title-on-light', !dark),
    sourcesFor: (book) => sourcesFor(book, false, SOUND),
    narrationSources: (epub, audio) => narrationSources(epub, audio, SOUND),
    appUpdates: { version: () => shell.version(), check: () => shell.checkUpdate(), load: (came) => shell.loadUpdate(came), install: () => shell.installUpdate() },
    desktop: {
      openSignInAgain: () => void shell.openSignInAgain().catch(() => {}),
      giveUpSignIn: () => void shell.giveUpSignIn().catch(() => {}),
      downloadsFolder: () => shell.downloadsFolder(),
      chooseDownloadsFolder: () => shell.chooseDownloadsFolder(),
      actOnWindow: (act) => void shell.actOnWindow(act).catch(() => {}),
      onMaximized(cb) {
        shape = cb;
        cb(maximized);
        return () => {
          if (shape === cb) shape = null;
        };
      },
      tray(now, act) {
        const stop = serveTray(now, act);
        sleep = (timer) => act({ do: 'sleep', timer });
        return () => {
          stop();
          sleep = null;
        };
      },
      habits: () => shell.habits(),
      setKeepInTray: (on) => shell.setKeepInTray(on),
      setStartWithWindows: (on) => shell.setStartWithWindows(on),
      beforeQuit(cb) {
        save = cb;
        return () => {
          if (save === cb) save = null;
        };
      },
    },
  };
}

export const desktopPlatform = (): PlatformImpl => ({ ...createDesktopPlatform(rust), scribe });
