/**
 * The two checks of the Android check screen. Their lines are read out or sent
 * as a picture, so they hold statuses, sizes and times, and never a file name,
 * file id, token or address.
 */
import { audioExt } from '../src/core/types';
import type { BardPlugin } from '../src/platform/capacitor/bridge';

type SignIn = Pick<BardPlugin, 'getToken' | 'signIn' | 'signOut'>;

export type Say = (line: string) => void;

/** Debug-only native part: plays the largest audio file in Drive. Failures reject with step and status. */
export interface CheckAudio {
  open(): Promise<{ bytes: number; seconds: number }>;
  /** `seconds` until sound; missing when none came. */
  jump(options: { percent: number }): Promise<{ seconds?: number }>;
  close(): Promise<void>;
}

const FILES = 'https://www.googleapis.com/drive/v3/files';
const RANGE_BYTES = 64 * 1024;
const GB = 1_000_000_000;
const LIMIT_SECONDS = 5;

const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'unknown error');

/** Ends a check whose reason is already on the screen. */
class Stopped extends Error {}

export async function signIn(bard: SignIn, say: Say): Promise<void> {
  try {
    const { granted } = await bard.signIn();
    say(granted ? 'Signed in.' : 'Not signed in. The Google screen was closed, access was not given, or Google does not know this app.');
  } catch (e) {
    say(`Sign-in failed: ${messageOf(e)}`);
  }
}

/** Runs one check with the buttons off. They come on again however it ends. */
export async function whileBusy(buttons: { disabled: boolean }[], say: Say, run: () => Promise<void>): Promise<void> {
  for (const button of buttons) button.disabled = true;
  try {
    await run();
  } catch (e) {
    // Unexpected, so its text may hold anything: the name only.
    say(`The check stopped: ${e instanceof Error ? e.name : 'unknown error'}`);
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

/** Can the screens call Drive from inside the app with a native token? */
export async function checkA(bard: SignIn, fetchFn: typeof fetch, say: Say): Promise<void> {
  let token = '';

  async function renewToken(force: boolean): Promise<void> {
    try {
      ({ token } = await bard.getToken({ force }));
    } catch (e) {
      const needsUi = (e as { code?: string }).code === 'needs-ui';
      say(needsUi ? 'Token: needs-ui. Tap Sign in first.' : `Token: ${messageOf(e)}`);
      throw new Stopped();
    }
  }

  async function get(step: string, url: string, wanted: number, range?: string): Promise<ArrayBuffer> {
    const ask = () =>
      fetchFn(url, { headers: { Authorization: `Bearer ${token}`, ...(range ? { Range: range } : {}) } });
    try {
      let response = await ask();
      if (response.status === 401) {
        say(`${step}: HTTP 401, trying a new token`);
        await renewToken(true);
        response = await ask();
      }
      if (response.status !== wanted) {
        void response.body?.cancel();
        say(`${step}: HTTP ${response.status}, wrong status (${wanted} expected)`);
        throw new Stopped();
      }
      const body = await response.arrayBuffer();
      say(`${step}: HTTP ${response.status}, ${body.byteLength} bytes`);
      return body;
    } catch (e) {
      if (!(e instanceof Stopped)) say(`${step}: no answer (blocked, or no network)`);
      throw new Stopped();
    }
  }

  let passed = false;
  try {
    await renewToken(false);
    say('Token: received');
    await get('App folder', `${FILES}?${new URLSearchParams({ spaces: 'appDataFolder', fields: 'files(id)', pageSize: '100' })}`, 200);
    const query = new URLSearchParams({
      q: "(mimeType contains 'audio/' or name contains '.m4b' or name contains '.mp3') and trashed=false",
      fields: 'files(id,name,size)',
      pageSize: '100',
    });
    const list = JSON.parse(new TextDecoder().decode(await get('Audio list', `${FILES}?${query}`, 200))) as {
      files?: { id: string; name: string; size?: string }[];
    };
    const file = list.files?.find((f) => audioExt(f.name) && Number(f.size) >= RANGE_BYTES);
    if (!file) {
      say('Audio list: no audio file in this Drive');
      throw new Stopped();
    }
    const audio = await get('64 KB of audio', `${FILES}/${file.id}?alt=media`, 206, `bytes=0-${RANGE_BYTES - 1}`);
    passed = audio.byteLength === RANGE_BYTES;
  } catch (e) {
    if (!(e instanceof Stopped)) say('An answer from Drive could not be read');
  }
  say(`CHECK A: ${passed ? 'PASS' : 'FAIL'}`);
}

/** Does a jump in a file of over 1 GB give sound quickly? */
export async function checkB(audio: CheckAudio, say: Say, listenMs = 2000): Promise<void> {
  say('Opening the largest audio file. You will hear parts of it.');
  try {
    const { bytes, seconds } = await audio.open();
    const size = `${(bytes / GB).toFixed(2)} GB`;
    say(`Largest audio file: ${size}, opened in ${seconds.toFixed(1)} s`);
    if (bytes <= GB) say('No file is over 1 GB, so this one is tested.');
    let passed = true;
    for (const percent of [10, 90, 50]) {
      const good = await jump(audio, percent, say);
      passed &&= good;
      await new Promise((resolve) => setTimeout(resolve, listenMs));
    }
    say(`CHECK B: ${passed ? 'PASS' : 'FAIL'}${passed && bytes <= GB ? `, but only with a file of ${size}` : ''}`);
  } catch (e) {
    say(`Could not open the file. ${messageOf(e)}`);
    say('CHECK B: FAIL');
  } finally {
    await audio.close().catch((e: unknown) => say(`Could not close the player. ${messageOf(e)}`));
  }
}

async function jump(audio: CheckAudio, percent: number, say: Say): Promise<boolean> {
  const step = `Jump to ${percent} %`;
  try {
    const { seconds } = await audio.jump({ percent });
    if (seconds === undefined) {
      say(`${step}: no sound`);
      return false;
    }
    const good = seconds <= LIMIT_SECONDS;
    // Two digits when over, so that 5.04 is not shown as "5.0 s, over 5 s".
    say(`${step}: sound after ${good ? `${seconds.toFixed(1)} s` : `${seconds.toFixed(2)} s, over ${LIMIT_SECONDS} s`}`);
    return good;
  } catch (e) {
    say(`${step}: ${messageOf(e)}`);
    return false;
  }
}
