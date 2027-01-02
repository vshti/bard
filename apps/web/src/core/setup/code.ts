/**
 * A Google key as an address, for the camera of another device: the website opens with the key filled in, or hands it to
 * the app. It stands behind the `#`, so no server hears of it, and it is no sign-in: each device still asks Google.
 */
import type { Credentials } from '../../platform/types';

/** Whose key: that of Bard's apps (type "Desktop app"), or that of the website (type "Web application"). */
export type KeyKind = 'app' | 'web';
export interface SetupCode {
  kind: KeyKind;
  key: Credentials;
}

export const WEBSITE = 'https://vshti.github.io/bard/';
export const APP_FILES = 'https://github.com/vshti/bard/releases/latest';
export const SETUP_PATH = '#/setup/with/';
const ENDS = '.apps.googleusercontent.com';
const ID = /^[\w-]{6,120}$/;
const SECRET = /^[\w-]{10,120}$/;

/** Null: this key isn't one of Google's usual ones, and would not come over whole. */
export function codeOf({ kind, key }: SetupCode): string | null {
  const id = key.clientId.endsWith(ENDS) ? key.clientId.slice(0, -ENDS.length) : '';
  return ID.test(id) && SECRET.test(key.clientSecret) ? `${kind === 'app' ? 'a' : 'w'}.${id}.${key.clientSecret}` : null;
}

export function readCode(text: string): SetupCode | null {
  const [kind, id, clientSecret, more] = text.split('.');
  if ((kind !== 'a' && kind !== 'w') || more !== undefined || !ID.test(id ?? '') || !SECRET.test(clientSecret ?? '')) return null;
  return { kind: kind === 'a' ? 'app' : 'web', key: { clientId: id! + ENDS, clientSecret: clientSecret! } };
}

export const setupAddress = (site: string, code: string): string => site + SETUP_PATH + code;

/** An address that Chrome on Android opens in the app, or where the app is to be had. */
export const appAddress = (code: string): string =>
  `intent://setup/${code}#Intent;scheme=bard;package=io.github.vshti.bard;S.browser_fallback_url=${encodeURIComponent(APP_FILES)};end`;
