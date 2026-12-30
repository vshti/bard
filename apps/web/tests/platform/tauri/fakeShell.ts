import { vi, type Mock } from 'vitest';
import type { Shell, ShellEvent } from '../../../src/platform/tauri/bridge';

/** The Rust part, as far as the page sees it. `say` is what it tells the page. */
export function fakeShell(): { shell: { [K in keyof Shell]: Mock<Shell[K]> }; say: (e: ShellEvent) => void } {
  let hear: (e: ShellEvent) => void = () => {};
  const nothing = () => vi.fn(async () => {});
  return {
    say: (e) => hear(e),
    shell: {
      listen: vi.fn(async (cb) => void (hear = cb)),
      account: vi.fn(async () => ({ state: 'signed-in' as const, key: 'abc.apps' })),
      setKey: nothing(),
      signIn: nothing(),
      openSignInAgain: nothing(),
      giveUpSignIn: nothing(),
      signOut: nothing(),
      token: vi.fn(async () => 'token-1'),
      mediaNames: nothing(),
      mediaCover: nothing(),
      mediaPlaying: nothing(),
      mediaPlace: nothing(),
      quitReady: nothing(),
    },
  };
}
