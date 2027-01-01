import { vi, type Mock } from 'vitest';
import type { AuthState } from '../../../src/platform/types';
import type { Shell, ShellEvent } from '../../../src/platform/tauri/bridge';

/** The Rust part, as far as the page sees it. `say` is what it tells the page. */
export function fakeShell(): { shell: { [K in keyof Shell]: Mock<Shell[K]> }; say: (e: ShellEvent) => void } {
  let hear: (e: ShellEvent) => void = () => {};
  const nothing = () => vi.fn(async () => {});
  return {
    say: (e) => hear(e),
    shell: {
      listen: vi.fn(async (cb) => void (hear = cb)),
      account: vi.fn(async (): Promise<{ state: AuthState; key: string | null; adds: boolean }> => ({ state: 'signed-in', key: 'abc.apps', adds: false })),
      setKey: nothing(),
      googleKey: vi.fn(async () => ({ id: '12-abc.apps.googleusercontent.com', secret: 'GOCSPX-a-made-up-secret' })),
      signIn: vi.fn(async (_add: boolean) => {}),
      openSignInAgain: nothing(),
      giveUpSignIn: nothing(),
      signOut: nothing(),
      token: vi.fn(async () => 'token-1'),
      mediaNames: nothing(),
      mediaCover: nothing(),
      mediaPlaying: nothing(),
      mediaPlace: nothing(),
      download: nothing(),
      removeDownload: nothing(),
      downloads: vi.fn(async () => ({ whole: [], loading: [], freeBytes: 0 })),
      online: nothing(),
      downloadsFolder: vi.fn(async () => ({ path: 'C:\\Books', left: 0 })),
      chooseDownloadsFolder: vi.fn(async () => ({ path: 'D:\\Bard books', left: 0 })),
      picture: vi.fn(async () => new Uint8Array([1, 2]).buffer),
      quitReady: nothing(),
      actOnWindow: nothing(),
      showBard: nothing(),
      pinned: vi.fn(async () => false),
      setPinned: nothing(),
      sizePlayer: nothing(),
      playerSize: vi.fn(async () => 100),
      setPlayerSize: nothing(),
      version: vi.fn(async () => '26.1231.525'),
      checkUpdate: vi.fn(async () => null),
      loadUpdate: nothing(),
      installUpdate: nothing(),
      habits: vi.fn(async () => ({ keepInTray: true, startWithWindows: false })),
      setKeepInTray: nothing(),
      setStartWithWindows: nothing(),
      geminiKey: vi.fn(async () => null),
      saveFile: vi.fn(async () => true),
      setGeminiKey: nothing(),
    },
  };
}
