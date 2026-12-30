/**
 * Plan 8: the reader's keys as the device keeps them, in one secret. Gemini's alone lies there as it is, as it did
 * before there was Claude; else it is JSON, which no key looks like.
 */
import type { Provider } from './asking';

export interface Keys {
  /** Who is asked. Has a key, unless none has. */
  use: Provider;
  gemini?: string;
  claude?: string;
}

export const NO_KEYS: Keys = { use: 'gemini' };

export function parseKeys(secret: string | null): Keys {
  if (!secret) return NO_KEYS;
  if (!secret.startsWith('{')) return { use: 'gemini', gemini: secret };
  try {
    const raw = JSON.parse(secret) as Record<string, unknown>;
    const of = (p: Provider): Partial<Keys> => (typeof raw[p] === 'string' && raw[p] ? { [p]: raw[p] } : {});
    return settled({ use: raw.use === 'claude' ? 'claude' : 'gemini', ...of('gemini'), ...of('claude') });
  } catch {
    return NO_KEYS;
  }
}

/** Null: there is nothing to keep. */
export function secretOf(keys: Keys): string | null {
  if (!keys.claude) return keys.gemini ?? null;
  return JSON.stringify(keys);
}

/** Who has no key can't be asked. */
export function settled(keys: Keys): Keys {
  if (keys[keys.use]) return keys;
  return { ...keys, use: keys.claude ? 'claude' : 'gemini' };
}

/** Whose key it is by its looks, so that it isn't sent to the other one. Null: can't be told. */
export const looksLike = (key: string): Provider | null => (key.startsWith('sk-ant-') ? 'claude' : key.startsWith('AIza') ? 'gemini' : null);
