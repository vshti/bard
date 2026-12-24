/**
 * Plan 3.1 Task 7: the screens of the demo Android app (mode `android-demo`).
 * The web app for now, with its Drive requests sent to the fake Drive on the PC
 * that runs the emulator, signed in with a made-up token. Task 10 puts the
 * Android platform in its place.
 *
 * Only reachable from `startApp()` behind that mode, so no other build has it.
 */
import { startAppWith } from '../app/compose';
import { webPlatform } from '../app/web';
import { WebPkceAuth } from '../platform/web/auth';
import { DEMO_AUTH_CHANNEL, DEMO_AUTH_DB_NAME } from '../platform/web/storageKeys';
import { TokenStore } from '../platform/web/tokenStore';
import type { AppContext } from '../ui/stores/app';

/** The emulator's name for the PC it runs on. */
export const FAKE_DRIVE_URL = 'http://10.0.2.2:5190';
const GOOGLE_API = 'https://www.googleapis.com/';

/** A `fetch` that sends what is meant for Drive to `base`, and nothing anywhere else. */
export function toFakeDrive(base: string, fetchImpl: typeof fetch = (input, init) => fetch(input, init)): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(GOOGLE_API)) throw new TypeError('The demo app talks to the fake Drive only');
    return fetchImpl(`${base}/${url.slice(GOOGLE_API.length)}`, init);
  };
}

export async function startAndroidDemo(): Promise<AppContext> {
  const tokens = new TokenStore(DEMO_AUTH_DB_NAME, DEMO_AUTH_CHANNEL);
  await tokens.setCredentials({ clientId: 'demo-client.apps.googleusercontent.com', clientSecret: 'demo-secret' });
  await tokens.setTokens({ accessToken: 'demo-token', expiresAt: Date.now() + 30 * 86_400_000, refreshToken: 'demo-refresh' });
  return startAppWith({
    platform: {
      ...webPlatform,
      usesServiceWorker: false,
      createAuth: ({ redirectUri, fetchFn, navigate }) => new WebPkceAuth(tokens, redirectUri, fetchFn, navigate),
    },
    deps: { fetchFn: toFakeDrive(FAKE_DRIVE_URL) },
  });
}
