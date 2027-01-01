import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AuthExpiredError } from '../../../src/core/drive/driveClient';
import { NativeAuth } from '../../../src/platform/capacitor/auth';
import { splitKey } from '../../../src/platform/keyText';
import { describeSignInError } from '../../../src/ui/signInErrors';
import { failing, fakePlugin } from './link';

const OUT = { signedIn: false, adds: false, key: '.com', old: false };

let plugin: ReturnType<typeof fakePlugin>['plugin'];
let anew: ReturnType<typeof vi.fn<() => void>>;
let toKey: ReturnType<typeof vi.fn<() => void>>;
let auth: NativeAuth;
beforeEach(() => {
  ({ plugin } = fakePlugin());
  anew = vi.fn<() => void>();
  toKey = vi.fn<() => void>();
  auth = new NativeAuth(plugin, anew, toKey);
});
afterEach(() => void vi.useRealTimers());

test('knows from the phone alone whether somebody is signed in', async () => {
  const heard: string[] = [];
  auth.subscribe((s) => heard.push(s));
  expect(auth.state()).toBe('signed-out');
  await auth.reload();
  expect(auth.state()).toBe('signed-in');
  plugin.isSignedIn.mockResolvedValue(OUT);
  await auth.reload();
  expect(heard).toEqual(['signed-in', 'signed-out']);
  expect(plugin.getToken).not.toHaveBeenCalled();
});

test('a phone that does not answer sends nobody to Setup, and holds nothing up', async () => {
  vi.useFakeTimers();
  plugin.isSignedIn.mockReturnValue(new Promise(() => {}));
  const reloaded = auth.reload();
  await vi.advanceTimersByTimeAsync(5_000);
  await reloaded;
  expect(auth.state()).toBe('signed-in');
});

test('each request gets a token from native, a forced one a new one; none is kept', async () => {
  await auth.reload();
  expect(await auth.getToken()).toBe('a-token');
  expect(await auth.getToken(true)).toBe('a-token');
  expect(plugin.getToken.mock.calls.map(([o]) => o.force)).toEqual([false, true]);
  expect(JSON.stringify(auth)).not.toContain('a-token');
});

test('without access the sign-in has expired; a token later on ends that', async () => {
  await auth.reload();
  plugin.getToken.mockImplementationOnce(failing('needs-ui'));
  await expect(auth.getToken()).rejects.toBeInstanceOf(AuthExpiredError);
  expect(auth.state()).toBe('expired');
  await auth.reload();
  expect(auth.state()).toBe('expired');
  await auth.getToken();
  expect(auth.state()).toBe('signed-in');
});

test('without a connection it is like any request that fails, and the state stays', async () => {
  await auth.reload();
  plugin.getToken.mockImplementationOnce(failing('network'));
  await expect(auth.getToken()).rejects.toBeInstanceOf(TypeError);
  expect(auth.state()).toBe('signed-in');
});

test('Google never answers: a request to Drive fails after a while, and holds nothing up for ever', async () => {
  vi.useFakeTimers();
  await auth.reload();
  plugin.getToken.mockReturnValue(new Promise(() => {}));
  const token = auth.getToken().catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await token).toBeInstanceOf(TypeError);
  expect(auth.state()).toBe('signed-in');
});

test('signing in starts the page anew, but not one that failed', async () => {
  for (const [why, says] of [
    ['access_denied', 'cancelled'], ['Network request failed', "Couldn't reach Google"], ['timed_out', "didn't finish"],
    ['other_project', "places wouldn't come along"], ['disk', "couldn't keep the sign-in"], ['missing_permission', 'every permission'],
    ['token exchange failed (401): invalid_client', "didn't accept this Client ID"],
  ]) {
    plugin.signIn.mockResolvedValueOnce({ granted: false, why });
    const failed = await auth.signIn().catch((e: Error) => e.message);
    expect(describeSignInError(failed as string).message).toContain(says);
  }
  expect([anew, toKey].flatMap((f) => f.mock.calls)).toEqual([]);
  await auth.signIn();
  expect(anew).toHaveBeenCalledOnce();
});

test('without a key the sign-in leads to where it is entered, from wherever it was asked for', async () => {
  plugin.isSignedIn.mockResolvedValue({ ...OUT, key: null });
  await auth.reload();
  expect(auth.state()).toBe('no-credentials');
  plugin.signIn.mockResolvedValueOnce({ granted: false, why: 'no_key' });
  await expect(auth.signIn()).rejects.toThrow('no_key');
  expect(toKey).toHaveBeenCalledOnce();
});

test('the key goes to the phone and nothing of it stays; only on request it comes back', async () => {
  plugin.isSignedIn.mockResolvedValue(OUT);
  await auth.setCredentials({ clientId: 'my-id', clientSecret: 'my-secret' });
  expect(plugin.setGoogleKey).toHaveBeenCalledWith({ id: 'my-id', secret: 'my-secret' });
  expect([auth.state(), await auth.clientIdSuffix()]).toEqual(['signed-out', '.com']);
  expect(JSON.stringify(auth)).not.toMatch(/my-secret|my-id/);
  expect(splitKey((await auth.keyText())!)).toEqual({ clientId: '12-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-a-made-up-secret' });
});

test('the old sign-in goes on with a new key beside it, until the sign-in with that', async () => {
  plugin.isSignedIn.mockResolvedValue({ ...OUT, signedIn: true, key: null, old: true });
  await auth.reload();
  expect([auth.state(), auth.isOldWay()]).toEqual(['signed-in', true]);
  plugin.isSignedIn.mockResolvedValue({ ...OUT, signedIn: true, old: true });
  await auth.setCredentials({ clientId: 'my-id', clientSecret: 'my-secret' });
  expect([auth.state(), auth.isOldWay()]).toEqual(['signed-in', true]);
  expect(await auth.getToken()).toBe('a-token');
});

test.each(['failed', 'never'])('signing out counts once native has no account, whatever it says (%s)', async (what) => {
  vi.useFakeTimers();
  await auth.reload();
  plugin.isSignedIn.mockResolvedValue(OUT);
  plugin.signOut.mockImplementation(what === 'never' ? () => new Promise(() => {}) : failing(what));
  const out = auth.signOut();
  await vi.advanceTimersByTimeAsync(10_000);
  await out;
  expect(auth.state()).toBe('signed-out');
  expect(anew).toHaveBeenCalledOnce();
});

test('signed out, but the phone did not store it: as native has it, and it says so', async () => {
  await auth.reload();
  plugin.isSignedIn.mockResolvedValue(OUT);
  plugin.signOut.mockImplementation(failing('disk'));
  await expect(auth.signOut()).rejects.toMatchObject({ name: 'SignOutError' });
  expect(auth.state()).toBe('signed-out');
  expect(anew).not.toHaveBeenCalled(); // the message would go with the page
  plugin.signOut.mockResolvedValue(undefined);
  await auth.signOut();
  expect(anew).toHaveBeenCalledOnce();
});

test('not signed out when native has the account still', async () => {
  await auth.reload();
  plugin.isSignedIn.mockResolvedValue({ ...OUT, signedIn: true });
  plugin.signOut.mockImplementation(failing('failed'));
  await expect(auth.signOut()).rejects.toMatchObject({ name: 'SignOutError' });
  expect(auth.state()).toBe('signed-in');
  expect(anew).not.toHaveBeenCalled();
});

test('adding books is known from the phone, and asked for only when it is wanted', async () => {
  expect(await auth.mayAdd()).toBe(false);
  await auth.signIn();
  await auth.signIn({ add: true });
  expect(plugin.signIn.mock.calls).toEqual([[{ add: false }], [{ add: true }]]);
  plugin.isSignedIn.mockResolvedValue({ ...OUT, signedIn: true, adds: true });
  expect(await auth.mayAdd()).toBe(true);
});
