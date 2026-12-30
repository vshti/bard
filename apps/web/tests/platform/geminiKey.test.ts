import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { TokenStore } from '../../src/platform/web/tokenStore';
import { createDesktopPlatform } from '../../src/platform/tauri/platform';
import { createAndroidPlatform } from '../../src/platform/capacitor/platform';
import type { SecretStore } from '../../src/platform/types';

/** Plan 8: kept on each kind of device in its own way. */
let kept: string | null = null;
const native = { geminiKey: async () => kept, setGeminiKey: async (key: string | null) => void (kept = key), onEvent: async () => {}, habits: async () => ({}), listen: async () => '' };
const android = { ...native, geminiKey: async () => (kept === null ? {} : { key: kept }), setGeminiKey: async ({ key }: { key: string | null }) => void (kept = key) };
it.each<[string, () => SecretStore]>([
  ['the browser', () => new TokenStore().geminiKey()],
  ['Windows', () => createDesktopPlatform(native as never).geminiKey()],
  ['Android', () => createAndroidPlatform(android as never).geminiKey()],
])('%s', async (_, make) => {
  const secret = make();
  expect(await secret.read()).toBeNull();
  await secret.write('a-key');
  expect(await secret.read()).toBe('a-key');
  await secret.write(null);
  expect(await secret.read()).toBeNull();
});
