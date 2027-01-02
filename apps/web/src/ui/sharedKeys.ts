/** Keys that go from one of the listener's devices to another, for the screens. */
import { splitKey } from '../platform/keyText';
import type { KeysGiven, SharedKey } from '../app/keyShare';
import type { AppContext } from './stores/app';

const NAMES: Record<SharedKey, string> = { google: 'Google key', gemini: 'Gemini key', claude: 'Claude key' };

/** "your Google key and Gemini key". */
export function namesOfKeys(keys: SharedKey[]): string {
  const names = keys.map((k) => NAMES[k]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
}

/** Keeps them here. Those of Gemini and Claude are asked first whether they are any good. What couldn't be kept comes back. */
export async function takeKeys(ctx: AppContext, given: KeysGiven): Promise<{ failed: SharedKey[] }> {
  const failed: SharedKey[] = [];
  for (const who of ['gemini', 'claude'] as const) {
    const key = given[who];
    if (key) await ctx.explain?.setKey(who, key).catch(() => failed.push(who));
  }
  if (given.google) {
    const key = splitKey(given.google);
    if (key) await ctx.auth.setCredentials(key).catch(() => failed.push('google'));
    else failed.push('google');
  }
  return { failed };
}
