import { vi } from 'vitest';
import type { BardPlugin, NativeDownloads, NativeEvent } from '../../../src/platform/capacitor/bridge';

/** A plugin that says yes to everything; `say` sends an event. */
export function fakePlugin() {
  let cb: (e: NativeEvent | null) => void = () => {};
  const done = () => vi.fn(async (_options?: unknown): Promise<void> => {});
  const plugin = {
    listen: vi.fn(async (_: object, to: typeof cb) => ((cb = to), 'callback')),
    load: done(),
    play: done(),
    pause: done(),
    seek: done(),
    setRate: done(),
    setVolume: done(),
    setEffects: done(),
    setSleep: done(),
    mayWrite: vi.fn(async () => ({ ours: true })),
    putHandoff: done(),
    putNarration: done(),
    putProgress: done(),
    letGo: done(),
    leave: done(),
    leaveScreen: done(),
    actOnBack: vi.fn(async (_options: { id: number }) => ({ act: true })),
    setPhone: done(),
    takeBack: vi.fn(async () => ({ id: 1, place: null })),
    returned: vi.fn(async (): Promise<{ back: { id: number; place: null } | null }> => ({ back: null })),
    putCover: done(),
    download: done(),
    cancelDownload: done(),
    removeDownload: done(),
    setDownloads: done(),
    downloads: vi.fn(async (): Promise<NativeDownloads> => ({ whole: [], loading: [], freeBytes: 0 })),
    device: vi.fn(async () => ({ maker: 'Google' })),
    barSigns: vi.fn(async () => ({ dark: false })),
    setPageKeys: done(),
    isSignedIn: vi.fn(async () => ({ signedIn: true })),
    getToken: vi.fn(async (_options: { force: boolean }) => ({ token: 'a-token' })),
    signIn: vi.fn(async () => ({ granted: true })),
    signOut: done(),
  } satisfies BardPlugin;
  return { plugin, say: (e: NativeEvent) => cb(e) };
}

export const failing = (code: string) => async (): Promise<never> => {
  throw Object.assign(new Error(code), { code });
};
