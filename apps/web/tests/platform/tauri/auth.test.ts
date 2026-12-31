import { beforeEach, expect, test, vi } from 'vitest';
import { AuthExpiredError } from '../../../src/core/drive/driveClient';
import { DesktopAuth } from '../../../src/platform/tauri/auth';
import { describeSignInError } from '../../../src/ui/signInErrors';
import { fakeShell } from './fakeShell';

let shell: ReturnType<typeof fakeShell>['shell'];
let anew: ReturnType<typeof vi.fn<() => void>>;
let auth: DesktopAuth;
beforeEach(() => {
  ({ shell } = fakeShell());
  anew = vi.fn<() => void>();
  auth = new DesktopAuth(shell, anew);
});

test('knows from the Rust part who is signed in, and shows only the end of the key', async () => {
  const heard: string[] = [];
  auth.subscribe((s) => heard.push(s));
  expect([auth.needsCredentials, auth.state()]).toEqual([true, 'no-credentials']);
  await auth.reload();
  await auth.reload();
  expect(heard).toEqual(['signed-in']);
  expect(await auth.clientIdSuffix()).toBe('abc.apps');
  expect(shell.token).not.toHaveBeenCalled();
});

test('hands the key over and keeps nothing of it', async () => {
  shell.account.mockResolvedValue({ state: 'signed-out', key: 'abc.apps', adds: false });
  await auth.setCredentials({ clientId: 'my-id', clientSecret: 'my-secret' });
  expect(shell.setKey).toHaveBeenCalledWith('my-id', 'my-secret');
  expect(auth.state()).toBe('signed-out');
  expect(JSON.stringify(auth)).not.toMatch(/my-secret|my-id/);
});

test('only a forced token names the one that Drive refused', async () => {
  await auth.getToken();
  shell.token.mockResolvedValue('token-2');
  expect(await auth.getToken(true)).toBe('token-2');
  await auth.getToken();
  expect(shell.token.mock.calls).toEqual([[null], ['token-1'], [null]]);
});

test('without access the sign-in has expired; a token later on ends that', async () => {
  await auth.reload();
  shell.token.mockRejectedValueOnce('needs-ui');
  shell.account.mockResolvedValueOnce({ state: 'expired', key: 'abc.apps', adds: false });
  await expect(auth.getToken()).rejects.toBeInstanceOf(AuthExpiredError);
  expect(auth.state()).toBe('expired');
  await auth.getToken();
  expect(auth.state()).toBe('signed-in');
});

test('without a connection it is like any request that fails, and the state stays', async () => {
  await auth.reload();
  shell.token.mockRejectedValueOnce('network');
  await expect(auth.getToken()).rejects.toBeInstanceOf(TypeError);
  expect(auth.state()).toBe('signed-in');
});

test('signing in starts the page anew, but not one that failed', async () => {
  const said = async (code: string): Promise<string> => {
    shell.signIn.mockRejectedValueOnce(code);
    return describeSignInError(await auth.signIn().then(() => '', (e: Error) => e.message)).message;
  };
  expect(await said('access_denied')).toContain('cancelled');
  expect(await said('timed_out')).toContain("didn't finish");
  expect(await said('missing_permission')).toContain('every permission');
  expect(anew).not.toHaveBeenCalled();
  await auth.signIn();
  expect(anew).toHaveBeenCalledOnce();
});

test('signing out starts the page anew once the Rust part has done it', async () => {
  await auth.reload();
  shell.signOut.mockRejectedValueOnce('vault');
  await expect(auth.signOut()).rejects.toBeTruthy();
  expect(anew).not.toHaveBeenCalled();
  shell.account.mockResolvedValue({ state: 'signed-out', key: 'abc.apps', adds: false });
  await auth.signOut();
  expect([auth.state(), anew.mock.calls.length]).toEqual(['signed-out', 1]);
});

test('adding books is known from the Rust part, and asked for only when it is wanted', async () => {
  await auth.reload();
  expect(await auth.mayAdd()).toBe(false);
  await auth.signIn();
  await auth.signIn({ add: true });
  expect(shell.signIn.mock.calls).toEqual([[false], [true]]);
  shell.account.mockResolvedValue({ state: 'signed-in', key: 'abc.apps', adds: true });
  await auth.reload();
  expect(await auth.mayAdd()).toBe(true);
});
