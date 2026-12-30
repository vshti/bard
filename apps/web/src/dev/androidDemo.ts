/**
 * Plan 3.1 Task 7: the screens of the demo Android app (mode `android-demo`).
 * The Android app, with its Drive requests sent to the fake Drive on the PC that
 * runs the emulator. The token is made up by the native part of the demo app.
 *
 * Only reachable from `startApp()` behind that mode, so no other build has it.
 */
import { startAppWith } from '../app/compose';
import type { AppContext } from '../ui/stores/app';
import { FakeGemini } from './fakeGemini';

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
  const { androidPlatform } = await import('../platform/capacitor/platform');
  return startAppWith({ platform: androidPlatform, deps: { fetchFn: toFakeDrive(FAKE_DRIVE_URL), geminiFetch: new FakeGemini().fetch } });
}
