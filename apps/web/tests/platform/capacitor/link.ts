import type { Along } from '../../../src/platform/types';
import { vi } from 'vitest';
import type { BardPlugin, NativeDownloads, NativeEvent, NativeNap } from '../../../src/platform/capacitor/bridge';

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
    playClip: done(),
    stopClip: done(),
    takeNap: vi.fn(async (): Promise<{ nap: NativeNap | null }> => ({ nap: null })),
    heard: vi.fn(async () => ({ heard: [], upTo: 0 })),
    dropHeard: done(),
    takeBack: vi.fn(async () => ({ id: 1, place: null })),
    returned: vi.fn(async (): Promise<{ back: { id: number; place: null } | null }> => ({ back: null })),
    putCover: done(),
    putPdf: done(),
    openPdf: vi.fn(async () => ({ pages: 1 })),
    pdfPage: vi.fn(async () => ({ base64: '' })),
    closePdf: done(),
    putFile: done(),
    saveFile: vi.fn(async () => ({ saved: true })),
    download: done(),
    cancelDownload: done(),
    removeDownload: done(),
    setDownloads: done(),
    downloads: vi.fn(async (): Promise<NativeDownloads> => ({ whole: [], loading: [], freeBytes: 0 })),
    device: vi.fn(async () => ({ maker: 'Google' })),
    putLastBooks: done(),
    along: vi.fn(async (): Promise<Along> => ({ state: 'on', tells: false, paired: [] })),
    setTells: done(),
    callPhone: done(),
    leavePhone: done(),
    askPhone: vi.fn(async () => ({ asked: true })),
    allowPaired: vi.fn(async () => ({ allowed: true })),
    openAndroid: done(),
    addPlayButton: vi.fn(async () => ({ added: true })),
    version: vi.fn(async () => ({ version: '26.1231.525' })),
    checkUpdate: vi.fn(async () => ({ version: null })),
    loadUpdate: done(),
    installUpdate: done(),
    openPanel: vi.fn(async () => {}),
    setPageKeys: done(),
    screenLight: vi.fn(async () => ({ light: 0.5 })),
    setScreenLight: done(),
    isSignedIn: vi.fn(async (): Promise<Awaited<ReturnType<BardPlugin['isSignedIn']>>> => ({ signedIn: true, adds: false, key: '.com', old: false })),
    setGoogleKey: done(),
    googleKey: vi.fn(async () => ({ id: '12-abc.apps.googleusercontent.com', secret: 'GOCSPX-a-made-up-secret' })),
    openSignInAgain: done(),
    giveUpSignIn: done(),
    getToken: vi.fn(async (_options: { force: boolean }) => ({ token: 'a-token' })),
    signIn: vi.fn(async (_options: { add: boolean }): Promise<{ granted: boolean; why?: string }> => ({ granted: true })),
    signOut: done(),
    geminiKey: vi.fn(async () => ({})),
    setGeminiKey: done(),
    sharedFiles: vi.fn(async (): Promise<{ id: number; files: Array<{ name: string; size: number }> }> => ({ id: 0, files: [] })),
    readShared: vi.fn(async (_options: { id: number; file: number; at: number; length: number }) => ({ base64: '' })),
    dropShared: done(),
  } satisfies BardPlugin;
  return { plugin, say: (e: NativeEvent) => cb(e) };
}

export const failing = (code: string) => async (): Promise<never> => {
  throw Object.assign(new Error(code), { code });
};
