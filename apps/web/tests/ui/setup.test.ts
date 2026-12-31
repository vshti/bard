// @vitest-environment jsdom
/**
 * Plan 1.1 Task 2 — Setup screen (findings #13, #22; screens.html §1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { get } from 'svelte/store';
import SetupScreen from '../../src/ui/screens/Setup.svelte';
import type { Library } from '../../src/core/types';
import { folderProblems, library, signInError } from '../../src/ui/stores/app';
import { describeSignInError } from '../../src/ui/signInErrors';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

const folder = (id: string, name: string) => ({ id, name, isFolder: true, trashed: false });
const TREE: Record<string, ReturnType<typeof folder>[]> = {
  root: [folder('a', 'Audiobooks'), folder('d', 'Documents')],
  a: [folder('s', 'Sanderson')],
  s: [],
};

function makeCtx(state: string, rootId: string | null = null) {
  return {
    auth: { state: () => state, setCredentials: vi.fn(), signIn: vi.fn() },
    drive: { listChildren: vi.fn(async (id: string) => TREE[id] ?? []), listSharedFolders: vi.fn(async () => [folder('c', 'Book club')]) },
    getRootId: () => rootId,
    setRootId: vi.fn(async () => {}),
  };
}

beforeEach(() => {
  location.hash = '';
});
afterEach(() => cleanup());

it('opens at the folder step when signed in without a library folder', async () => {
  h.ctx = makeCtx('signed-in');
  render(SetupScreen);
  expect(await screen.findByText('Step 3 of 4')).toBeTruthy();
  expect(await screen.findByRole('button', { name: /Audiobooks/ })).toBeTruthy();
});

it('opens at the sign-in step when signed out', async () => {
  h.ctx = makeCtx('signed-out');
  render(SetupScreen);
  expect(await screen.findByText('Step 2 of 4')).toBeTruthy();
});

it('breadcrumb shows My Drive once; every crumb but the last navigates', async () => {
  h.ctx = makeCtx('signed-in');
  render(SetupScreen);
  await fireEvent.click(await screen.findByRole('button', { name: /Audiobooks/ }));
  await fireEvent.click(await screen.findByRole('button', { name: /Sanderson/ }));
  const crumbs = screen.getByRole('navigation', { name: 'Folder path' });
  expect(crumbs.textContent?.match(/My Drive/g)).toHaveLength(1);
  // Last crumb is plain text, not a button.
  expect(crumbs.querySelectorAll('button')).toHaveLength(2);
  await fireEvent.click(screen.getByRole('button', { name: 'Audiobooks' }));
  expect(await screen.findByRole('button', { name: /Use “Audiobooks”/ })).toBeTruthy();
});

it('choosing My Drive passes the root alias for the app to resolve', async () => {
  const ctx = makeCtx('signed-in');
  h.ctx = ctx;
  render(SetupScreen);
  await fireEvent.click(await screen.findByRole('button', { name: /Use “My Drive”/ }));
  expect(ctx.setRootId).toHaveBeenCalledWith('root', 'My Drive');
});

it('a folder shared by someone else can be the first one', async () => {
  const ctx = makeCtx('signed-in');
  h.ctx = ctx;
  render(SetupScreen);
  await fireEvent.click(await screen.findByRole('button', { name: 'Shared with me' }));
  await fireEvent.click(await screen.findByRole('button', { name: 'Book club' }));
  await fireEvent.click(await screen.findByRole('button', { name: 'Use “Book club”' }));
  expect(ctx.setRootId).toHaveBeenCalledWith('c', 'Book club');
});

it('Back returns to the previous step', async () => {
  h.ctx = makeCtx('signed-out');
  render(SetupScreen);
  await screen.findByText('Step 2 of 4');
  await fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  expect(await screen.findByText('Step 1 of 4')).toBeTruthy();
});

it('the guide link opens the in-app setup guide', async () => {
  h.ctx = makeCtx('no-credentials');
  render(SetupScreen);
  const link = await screen.findByRole('link', { name: /How to create one/ });
  expect(link.getAttribute('href')).toBe('#/guide');
});

describe('scan step (plan 1.2 Task 10, M7)', () => {
  afterEach(() => folderProblems.set({}));

  function scanCtx(fail?: 'threw' | 'only this one') {
    const ctx = {
      ...makeCtx('signed-in', null),
      getRootId: () => 'a',
      refreshLibrary: vi.fn(async (onProgress: (n: number) => void) => {
        onProgress(7);
        if (fail === 'threw') throw new Error('network down');
        if (fail === 'only this one') folderProblems.set({ a: 'later' });
        library.set({ rootId: 'a', books: { b1: {}, b2: {}, b3: {} }, series: {}, top: [] } as unknown as Library);
        return true;
      }),
      loadProgress: vi.fn(async () => {}),
    };
    return ctx;
  }

  it('after the scan it reports folders and books and waits for Go to library', async () => {
    h.ctx = scanCtx();
    render(SetupScreen);
    await fireEvent.click(await screen.findByRole('button', { name: /Use “My Drive”/ }));
    // Plan 1.2 Task 15: the Bard wording.
    expect(await screen.findByText('Gathering your tales… 7 folders scanned · 3 books found')).toBeTruthy();
    expect(location.hash).toBe('');
    await fireEvent.click(screen.getByRole('button', { name: 'Go to library' }));
    expect(location.hash).toBe('#/library');
  });

  it.each(['threw', 'only this one'] as const)('a failed scan (%s) offers Scan again and Choose a different folder', async (fail) => {
    h.ctx = scanCtx(fail);
    render(SetupScreen);
    await fireEvent.click(await screen.findByRole('button', { name: /Use “My Drive”/ }));
    expect(await screen.findByRole('button', { name: 'Scan again' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Choose a different folder' }));
    expect(await screen.findByText('Step 3 of 4')).toBeTruthy();
  });
});

it.each([
  ['gone', "This folder can't be found in Drive."],
  ['later', "Bard couldn't read this folder just now."],
] as const)('the only folder can not be read (%s): plain words, not those of Drive', async (problem, words) => {
  h.ctx = {
    ...makeCtx('signed-in'),
    getRootId: () => 'a',
    refreshLibrary: async () => {
      folderProblems.set({ a: problem });
      throw new Error('Drive API 404: notFound');
    },
  };
  render(SetupScreen);
  await fireEvent.click(await screen.findByRole('button', { name: /Use “My Drive”/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent(words);
  expect(screen.queryByText(/404/)).toBeNull();
  folderProblems.set({});
});

it('what an earlier scan met is not said of one that fails otherwise', async () => {
  folderProblems.set({ a: 'gone' });
  h.ctx = { ...makeCtx('signed-in'), getRootId: () => 'a', refreshLibrary: () => Promise.reject(new Error('Failed to fetch')) };
  render(SetupScreen);
  await fireEvent.click(await screen.findByRole('button', { name: /Use “My Drive”/ }));
  expect(await screen.findByRole('alert')).not.toHaveTextContent("can't be found");
  folderProblems.set({});
});

describe('setup copy and errors (plan 1.2 Task 13)', () => {
  afterEach(() => {
    sessionStorage.clear();
    signInError.set(null);
  });

  it('step 1 shows origin and redirect URI', async () => {
    h.ctx = makeCtx('no-credentials');
    render(SetupScreen);
    const origin = await screen.findByText(location.origin, { selector: 'code' });
    expect(origin.closest('p')).toHaveTextContent('Authorized JavaScript origin');
    const redirect = screen.getByText(`${location.origin}${import.meta.env.BASE_URL}`, { selector: 'code' });
    expect(redirect.closest('p')).toHaveTextContent('Authorized redirect URI');
    expect(screen.getByRole('button', { name: 'Copy origin' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy redirect URI' })).toBeTruthy();
  });

  it('draft key survives a visit to the guide', async () => {
    h.ctx = makeCtx('no-credentials');
    const first = render(SetupScreen);
    await fireEvent.input(await screen.findByLabelText('Client ID'), { target: { value: 'abc.apps.googleusercontent.com' } });
    await fireEvent.input(screen.getByLabelText('Client secret'), { target: { value: 'shh' } });
    first.unmount(); // off to #/guide and back
    render(SetupScreen);
    expect((await screen.findByLabelText('Client ID') as HTMLInputElement).value).toBe('abc.apps.googleusercontent.com');
    expect((screen.getByLabelText('Client secret') as HTMLInputElement).value).toBe('shh');
    // Never localStorage, where only settings of the screens are.
    const stored = Object.entries({ ...localStorage }).flat().join(' ');
    expect(stored).not.toMatch(/shh|googleusercontent/);
  });

  it('a saved key clears the draft', async () => {
    h.ctx = makeCtx('no-credentials');
    render(SetupScreen);
    await fireEvent.input(await screen.findByLabelText('Client ID'), { target: { value: 'abc' } });
    await fireEvent.input(screen.getByLabelText('Client secret'), { target: { value: 'shh' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await vi.waitFor(() => expect(sessionStorage.length).toBe(0));
  });

  it('step 2 shows a sign-in error for people, with the raw text behind details', async () => {
    signInError.set(describeSignInError('token exchange failed (401): invalid_client'));
    h.ctx = makeCtx('signed-out');
    render(SetupScreen);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Google didn't accept this Client ID or secret. Check them in step 1.");
    expect(alert.querySelector('details')).toHaveTextContent('invalid_client');
  });

  it('pressing Sign in again clears the error', async () => {
    signInError.set(describeSignInError('sign-in failed: access_denied'));
    const ctx = makeCtx('signed-out');
    h.ctx = ctx;
    render(SetupScreen);
    expect(await screen.findByText("Sign-in was cancelled. Try again when you're ready.")).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    expect(ctx.auth.signIn).toHaveBeenCalled();
    expect(get(signInError)).toBeNull();
    expect(screen.queryByText(/Sign-in was cancelled/)).toBeNull();
  });

  it('folder step shows loading, not "No subfolders"', async () => {
    let release: () => void = () => {};
    const ctx = makeCtx('signed-in');
    ctx.drive.listChildren = vi.fn(
      (id: string) => new Promise((resolve) => (release = () => resolve(TREE[id] ?? []))),
    ) as typeof ctx.drive.listChildren;
    h.ctx = ctx;
    render(SetupScreen);
    expect(await screen.findByText('Loading folders…')).toBeTruthy();
    expect(screen.queryByText(/No subfolders/)).toBeNull();
    expect(screen.getByRole('button', { name: /Use “My Drive”/ })).toBeDisabled();
    release();
    expect(await screen.findByRole('button', { name: /Audiobooks/ })).toBeTruthy();
  });

  it('a failed folder list says so, offers Try again and disables Use', async () => {
    const ctx = makeCtx('signed-in');
    ctx.drive.listChildren = vi.fn(async () => {
      throw new Error('Drive API 503: backendError');
    }) as typeof ctx.drive.listChildren;
    h.ctx = ctx;
    render(SetupScreen);
    expect(await screen.findByText("Couldn't load your folders.")).toBeTruthy();
    expect(screen.getByRole('button', { name: /Use “My Drive”/ })).toBeDisabled();
    expect(screen.getByText('Drive API 503: backendError', { selector: 'details *' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('describeSignInError', () => {
  it.each([
    ['sign-in failed: access_denied', "Sign-in was cancelled. Try again when you're ready."],
    ['state mismatch — possible CSRF, refusing the code', "Sign-in didn't finish in this tab. Start again from here."],
    ['sign-in was not started in this tab', "Sign-in didn't finish in this tab. Start again from here."],
    ['token exchange failed (400): redirect_uri_mismatch', 'Google rejected the redirect address. Check it matches step 1 exactly.'],
    ['token exchange failed (401): invalid_client', "Google didn't accept this Client ID or secret. Check them in step 1."],
    ['Failed to fetch', "Couldn't reach Google. Check your connection."],
    ['something odd', 'Sign-in failed.'],
  ])('%s', (raw, message) => {
    expect(describeSignInError(raw).message).toBe(message);
  });

  it('never repeats a token or code in the details', () => {
    const d = describeSignInError('token exchange failed: code=4/0AeanS0abcdefghijklmnopqrstuvwxyz1234 ya29.a0AfH6SMBxyzxyzxyzxyzxyzxyz');
    expect(d.detail).not.toContain('4/0AeanS0abcdefghijklmnopqrstuvwxyz1234');
    expect(d.detail).not.toContain('ya29.a0AfH6SMBxyzxyzxyzxyzxyzxyz');
  });
});
