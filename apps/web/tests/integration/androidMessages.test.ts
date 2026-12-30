// @vitest-environment jsdom
/**
 * Plan 3.1 Task 11: what the listener is told when something goes wrong on Android. The real app over a scripted
 * phone, and the message as it is on screen. No message, and no button in one, may cost a place.
 */
import { get } from 'svelte/store';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Trouble } from '../../src/platform/capacitor/bridge';
import App from '../../src/App.svelte';
import ConflictHost from '../../src/ui/components/ConflictHost.svelte';
import MiniPlayer from '../../src/ui/components/MiniPlayer.svelte';
import PhoneNotices from '../../src/ui/components/PhoneNotices.svelte';
import Transport from '../../src/ui/components/player/Transport.svelte';
import LibraryScreen from '../../src/ui/screens/Library.svelte';
import SettingsScreen from '../../src/ui/screens/Settings.svelte';
import { authState, controllerState, library, openAndShow, openResult, progressByBook, settings } from '../../src/ui/stores/app';
import { Phone, rest, wait } from './androidPhone';
import { BOOK, remoteRecord } from './devices';
import { FakeDrive } from './fakeDrive';

const MIN = 60_000;
let drive: FakeDrive;
let phone: Phone;
const book = () => get(library).books[BOOK]!;
const state = () => get(controllerState)!;
const alerts = (): string[] => screen.queryAllByRole('alert').map((e) => e.textContent!.replace(/\s+/g, ' ').trim());
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

const unhandled: unknown[] = [];
const onUnhandled = (e: unknown): void => void unhandled.push(e);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T10:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
  location.hash = '#/library';
  drive = new FakeDrive();
  phone = new Phone(drive);
});
afterEach(async () => {
  cleanup();
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await new Promise((resolve) => setImmediate(resolve));
  process.off('unhandledRejection', onUnhandled);
  expect(unhandled).toEqual([]);
  expect(phone.native.trespasses).toEqual([]);
});

async function playing(): Promise<void> {
  await phone.boot();
  render(PhoneNotices);
  await phone.open();
  await phone.toggle();
  phone.player.reach(10 * MIN);
  await rest();
  expect([state().playing, alerts()]).toEqual([true, []]);
}

describe('the place does not come back from the player', () => {
  test('it says so, stays on the screen, and Try again brings it back at once', async () => {
    const booted = phone.boot((page) => (page.fails.takeBack = 'failed'));
    await wait(8_000);
    await booted;
    render(PhoneNotices);
    void openAndShow(book());
    await wait(3_000);
    expect(alerts()).toEqual([expect.stringMatching(/^Bard's player isn't giving your place back yet, so no book can be opened\. Bard keeps trying\./)]);
    expect(location.hash).toBe('#/library');
    delete phone.page.fails.takeBack;
    const calls = phone.page.calls.length;
    await press('Try again');
    await rest();
    expect(phone.page.calls.slice(calls)).toContain('takeBack');
    expect(alerts()).toEqual([]);
    await openAndShow(book()).then(rest);
    expect([location.hash, state().bookId, state().awaitingDecision]).toEqual(['#/player', BOOK, false]);
  });

  test('a phone that is full has words of its own', async () => {
    const booted = phone.boot((page) => (page.fails.takeBack = 'disk'));
    await wait(8_000);
    await booted;
    render(PhoneNotices);
    expect(alerts()).toEqual([expect.stringMatching(/on this phone, so no book can be opened\. Free some space/)]);
  });

  test('so has a page that can store nothing itself', async () => {
    await phone.boot();
    await phone.open();
    await phone.toggle();
    await phone.leave();
    await wait(16_000);
    phone.native.hear(12 * MIN);
    phone.kill();
    const { set } = phone.kv;
    // The rest of the app gets its small things stored: this is about the place.
    phone.kv.set = async (key, v) => {
      if (/^(progress|syncq|taken)\//.test(key)) throw new DOMException('full', 'QuotaExceededError');
      return set(key, v);
    };
    const booted = phone.boot();
    await wait(8_000);
    await booted;
    render(PhoneNotices);
    expect(alerts()).toEqual([expect.stringMatching(/on this phone, so no book can be opened\. Free some space/)]);
    expect(phone.native.kept!.partOffsetMs).toBe(12 * MIN); // native keeps it
    phone.kill();
    cleanup();
    phone.kv.set = set;
    await phone.boot();
    expect(phone.local()!.partOffsetMs).toBe(12 * MIN);
  });

  test('says nothing for a first try that fails', async () => {
    const booted = phone.boot((page) => (page.fails.takeBack = 'failed'));
    await wait(1_000);
    render(PhoneNotices);
    expect(alerts()).toEqual([]);
    delete phone.page.fails.takeBack;
    await wait(8_000);
    await booted;
    expect(alerts()).toEqual([]);
  });
});

describe('the place is saved here, but goes nowhere', () => {
  test.each([['failed', /isn't answering, so your other devices don't get it yet/], ['disk', /this phone is too full for Bard to send it/]] as const)(
    'the player does not confirm that it was taken (%s)', async (why, words) => {
      await playing();
      await phone.leave();
      phone.native.fails.returned = 99;
      if (why === 'disk') phone.page.fails.returned = 'disk';
      await phone.comeBack();
      await wait(1_000);
      expect(alerts()).toEqual([]);
      await wait(12_000);
      expect(alerts()).toEqual([expect.stringMatching(words)]);
      expect(phone.local()!.partOffsetMs).toBe(10 * MIN);
      phone.native.fails.returned = 0;
      delete phone.page.fails.returned;
      await press('Try again');
      await rest();
      expect(alerts()).toEqual([]);
    });

  test('it stores nothing while a book plays: said at once, and gone with the next place that is stored', async () => {
    let full = false;
    const { set } = phone.kv;
    phone.kv.set = async (key, v) => {
      if (full && key.startsWith('progress/')) throw new DOMException('full', 'QuotaExceededError');
      return set(key, v);
    };
    await playing();
    full = true;
    phone.player.reach(12 * MIN);
    await phone.toggle();
    await rest();
    expect(alerts()).toEqual([expect.stringMatching(/^Bard can't save your place on this device/)]);
    await press('Try again');
    await rest();
    expect(alerts()).toHaveLength(1);
    full = false;
    await press('Try again');
    await rest();
    expect([alerts(), phone.local()!.partOffsetMs]).toEqual([[], 12 * MIN]);
  });
});

describe('the player stops by itself', () => {
  test.each<[Trouble, RegExp, string]>([
    ['NoConnection', /^No connection, so the sound stopped\. Your place is saved\./, 'Try again'],
    ['FileChanged', /^This book's file changed in Drive\. Press Play to go on from your place\./, 'Play'],
    ['CantPlay', /^This file can't be played\. Your place is saved\./, 'Try again'],
    ['PhoneFile', /^Bard can't read its own data on this phone\. Nothing is wrong with your book\./, 'Try again'],
  ])('%s is said, and Play is one tap away', async (trouble, words, button) => {
    await playing();
    phone.page.stopFor(trouble);
    await rest();
    expect(alerts()).toEqual([expect.stringMatching(words)]);
    expect(state().playing).toBe(false);
    expect(phone.local()!.partOffsetMs).toBe(10 * MIN);
    await press(button);
    await rest();
    expect([state().playing, alerts()]).toEqual([true, []]);
  });

  test('SignInNeeded: one message, not two', async () => {
    await playing();
    phone.page.stopFor('SignInNeeded');
    await rest();
    expect(alerts()).toEqual([expect.stringMatching(/^Google needs you to sign in again before Bard can play on\. Your place is saved\./)]);
    phone.account.token = 'needs-ui';
    phone.page.stopFor('SignInNeeded');
    await rest();
    expect([get(authState), alerts()]).toEqual(['expired', []]); // App has the banner for that
  });

  test('signing in again to the end: the message is gone, and Play works', async () => {
    await playing();
    phone.account.token = 'needs-ui';
    phone.page.stopFor('SignInNeeded');
    await rest();
    expect(get(authState)).toBe('expired');
    await phone.ctx.auth.signIn();
    expect(phone.restarts).toBe(1);
    cleanup();
    phone.kill();
    await phone.boot();
    render(PhoneNotices);
    await rest();
    expect([get(authState), alerts()]).toEqual(['signed-in', []]);
    await phone.toggle();
    expect([state().playing, state().bookMs]).toEqual([true, 10 * MIN]);
  });

  test('another trouble is still told to the next page', async () => {
    await playing();
    phone.page.stopFor('CantPlay');
    await rest();
    cleanup();
    phone.kill();
    await phone.boot();
    render(PhoneNotices);
    await rest();
    expect(alerts()).toEqual([expect.stringMatching(/^This file can't be played/)]);
  });

  test('what went wrong before there was a page is told too', async () => {
    await phone.boot();
    render(PhoneNotices);
    phone.page.troubleBefore('PhoneFile');
    await rest();
    expect(alerts()).toEqual([expect.stringMatching(/on this phone/)]);
  });
});

describe('a book that does not load', () => {
  test('opening it: says which, stays here, and Try again opens it at its place', async () => {
    await playing();
    await phone.toggle();
    await phone.open('f-wok-file');
    phone.page.fails.load = 'failed';
    await openAndShow(book()).then(rest);
    expect(alerts()).toEqual([expect.stringMatching(new RegExp(`^“${book().title}” couldn't be opened\\. Your place is saved\\.`))]);
    expect(location.hash).toBe('#/library');
    expect(phone.local()!.partOffsetMs).toBe(10 * MIN);
    delete phone.page.fails.load;
    await press('Try again');
    await rest();
    expect(alerts()).toEqual([]);
    expect([location.hash, state().bookId, state().awaitingDecision, state().bookMs]).toEqual(['#/player', BOOK, false, 10 * MIN]);
  });

  /** One that was never read, so it fails before the player hears of it. */
  async function anotherFails(): Promise<string> {
    const other = get(library).books['f-wok-file']!;
    const { index } = phone.ctx;
    const ensure = index.ensure.bind(index);
    vi.spyOn(index, 'ensure').mockImplementation(async (b) => {
      if (b.id === other.id) throw new TypeError('Failed to fetch');
      return ensure(b);
    });
    await openAndShow(other).then(rest);
    expect(alerts()).toEqual([expect.stringContaining(`“${other.title}” couldn't be opened`)]);
    expect(state().bookId).toBe(BOOK);
    return other.title;
  }

  test('its message does not hide why the open book stops, and Try again is for the one it names', async () => {
    await playing();
    await anotherFails();
    expect(state().playing).toBe(true);
    phone.page.stopFor('NoConnection');
    await rest();
    expect(alerts()).toEqual([expect.stringMatching(/^No connection, so the sound stopped/)]);
    await press('Try again');
    await rest();
    expect([state().bookId, state().playing, state().bookMs, alerts()]).toEqual([BOOK, true, 10 * MIN, []]);
  });

  test('tapped after the open book stopped, it is said, and Try again is for it', async () => {
    await playing();
    phone.page.stopFor('NoConnection');
    await rest();
    await anotherFails();
    vi.mocked(phone.ctx.index.ensure).mockRestore();
    await press('Try again');
    await rest();
    expect([location.hash, state().bookId, alerts()]).toEqual(['#/player', 'f-wok-file', []]);
  });

  test('native saying the old trouble once more does not take its message away', async () => {
    await playing();
    phone.page.stopFor('NoConnection');
    await rest();
    const title = await anotherFails();
    phone.page.stopFor('NoConnection'); // every change of the player's state comes with the trouble it still has
    await rest();
    expect(alerts()).toEqual([expect.stringContaining(`“${title}” couldn't be opened`)]);
  });

  test('the open book plays on and stops the same way: that is news again', async () => {
    await playing();
    phone.page.stopFor('NoConnection');
    await rest();
    await anotherFails();
    await phone.toggle();
    phone.page.stopFor('NoConnection');
    await rest();
    expect(alerts()).toEqual([expect.stringMatching(/^No connection, so the sound stopped/)]);
  });

  test('its message goes when the listener plays the open book', async () => {
    await playing();
    await phone.toggle();
    await anotherFails();
    await phone.toggle();
    expect([state().playing, alerts()]).toEqual([true, []]);
  });

  test('its message goes with the screen it came up on', async () => {
    await playing();
    await anotherFails();
    location.hash = '#/player';
    await rest();
    expect([state().bookId, state().playing, alerts()]).toEqual([BOOK, true, []]);
  });

  /** The iPad was further on in the book, and the listener is asked which place they want. */
  async function asked(): Promise<void> {
    await playing();
    await phone.toggle();
    await phone.open('f-wok-file');
    settings.update((s) => ({ ...s, followLastPosition: false }));
    vi.setSystemTime(Date.now() + 5 * MIN);
    const at = new Date().toISOString();
    drive.writeAppData(`progress/${BOOK}.json`, JSON.stringify({ ...remoteRecord(drive), partOffsetMs: 20 * MIN, bookPositionMs: 20 * MIN, listenedAt: at, updatedAt: at, deviceId: 'ipad', deviceName: 'iPad' }));
    render(ConflictHost);
    await openAndShow(book()).then(rest);
    expect(get(openResult)?.kind).toBe('other-device');
  }

  test('after the answer to "which place?": the answer holds, and Try again gets there', async () => {
    await asked();
    phone.page.fails.load = 'failed';
    await press('Resume there');
    await rest();
    expect(alerts()).toEqual([expect.stringMatching(/couldn't be opened\. Your place is saved\./)]);
    delete phone.page.fails.load;
    await press('Try again');
    await rest();
    expect([get(openResult), alerts(), state().awaitingDecision, state().bookMs]).toEqual([null, [], false, 20 * MIN]);
    expect(state().playing).toBe(true); // as a tap on the book does
  });

  test('the open book did not load, then another one is tapped and fails: that one is said', async () => {
    await playing();
    await phone.toggle();
    await phone.open('f-wok-file');
    phone.page.fails.load = 'failed';
    await openAndShow(book()).then(rest);
    expect([state().bookId, state().stuck]).toEqual([BOOK, true]);
    delete phone.page.fails.load;
    const other = await anotherFails();
    expect(state().stuck).toBe(true);
    vi.mocked(phone.ctx.index.ensure).mockRestore();
    await press('Try again');
    await rest();
    expect([get(library).books[state().bookId!]!.title, alerts()]).toEqual([other, []]);
  });

  test('another one fails, then the open book does not load: that is said', async () => {
    await asked();
    await anotherFails();
    phone.page.fails.load = 'failed';
    await press('Resume there');
    await rest();
    expect([state().bookId, state().stuck]).toEqual([BOOK, true]);
    expect(alerts()).toEqual([expect.stringContaining(`“${book().title}” couldn't be opened`)]);
    delete phone.page.fails.load;
    await press('Try again');
    await rest();
    expect([state().bookId, state().bookMs, alerts()]).toEqual([BOOK, 20 * MIN, []]);
  });

  test('storage refuses the place of the open book: that is why, and it is not called saved', async () => {
    const { set } = phone.kv;
    let full = false;
    phone.kv.set = async (key, v) => {
      if (full && key.startsWith('progress/')) throw new DOMException('full', 'QuotaExceededError');
      return set(key, v);
    };
    await playing();
    phone.player.reach(12 * MIN);
    full = true;
    const swallow = vi.spyOn(phone.ctx.controller, 'saveNow').mockImplementation(async () => {});
    await phone.toggle(); // else its save, which nobody waits for, is an unhandled rejection
    swallow.mockRestore();
    const other = get(library).books['f-wok-file']!;
    await openAndShow(other).then(rest);
    expect(alerts()).toEqual([expect.stringContaining(`“${other.title}” wasn't opened, because your place in “${book().title}” couldn't be saved.`)]);
    expect([location.hash, state().bookId, state().bookMs]).toEqual(['#/library', BOOK, 12 * MIN]);
    full = false;
    await press('Try again');
    await rest();
    expect([state().bookId, phone.local().partOffsetMs, alerts()]).toEqual(['f-wok-file', 12 * MIN, []]);
  });
});

describe('signing out', () => {
  test('shows that it is under way, and a second tap does nothing', async () => {
    await playing();
    phone.page.fails.pause = 'never'; // it takes its time
    render(SettingsScreen);
    await press('Sign out');
    await rest();
    const button = screen.getByRole('button', { name: 'Signing out…' });
    expect(button).toBeDisabled();
    expect(screen.getByText(/This can take up to half a minute/)).toBeInTheDocument();
    await fireEvent.click(button);
    await wait(30_000);
    expect(phone.page.calls.filter((c) => c === 'signOut')).toHaveLength(1);
    expect([get(authState), phone.restarts]).toEqual(['signed-out', 1]);
    expect(phone.local()!.partOffsetMs).toBe(10 * MIN);
  });

  test('a phone that did not store it: signed out as native is, says so, and tries again', async () => {
    await playing();
    drive.offline = true; // the last place is not in Drive
    phone.page.signOutNotStored = true;
    render(SettingsScreen);
    await press('Sign out');
    await wait(3_000);
    expect(alerts()).toEqual([expect.stringMatching(/^Bard couldn't sign out completely\. After a restart you may still be signed in\./)]);
    expect([get(authState), phone.restarts]).toEqual(['signed-out', 0]);
    phone.page.signOutNotStored = false;
    await press('Try again');
    await wait(15_000);
    expect([get(authState), phone.restarts]).toEqual(['signed-out', 1]);
    expect(phone.local()!.partOffsetMs).toBe(10 * MIN);
    // The same listener comes back, and nothing is lost.
    drive.offline = false;
    phone.account.signedIn = true;
    cleanup();
    phone.kill();
    await phone.boot();
    await wait(10_000);
    expect(remoteRecord(drive)!.partOffsetMs).toBe(10 * MIN);
  });

  test('the message stays when Sign in takes the place of the screen', async () => {
    await phone.boot();
    render(App);
    await rest();
    phone.page.signOutNotStored = true;
    location.hash = '#/settings';
    await rest();
    await press('Sign out');
    await wait(3_000);
    expect(location.hash).toBe('#/setup/signin');
    expect(alerts()).toEqual([expect.stringMatching(/^Bard couldn't sign out completely/)]);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  test('native still has the account: not signed out', async () => {
    await phone.boot();
    render(PhoneNotices);
    phone.page.signOutFails = true;
    await phone.ctx.services.signOut();
    expect([get(authState), phone.restarts, alerts().length]).toEqual(['signed-in', 0, 1]);
  });
});

test('forgetting a book whose place native still has: says that, not that there is no connection', async () => {
  await playing();
  await phone.toggle();
  await phone.leave();
  phone.page.fails.takeBack = 'failed';
  phone.native.showAgain();
  await rest();
  const gone = { ...book(), id: 'gone' };
  progressByBook.update((m) => ({ ...m, gone: { ...m[BOOK]!, bookId: gone.id } }));
  render(LibraryScreen, { mode: 'library' });
  await press('Forget');
  await wait(7_000);
  expect(document.body.textContent).toContain("Bard's player still has this book's place, so nothing was deleted. Try again in a moment.");
  expect(document.body.textContent).not.toContain('connection');
});

describe('playing without a sound', () => {
  test.each<['waiting' | 'held', string]>([['waiting', 'Waiting for sound…'], ['held', 'Another app has the sound']])('%s shows, and Pause still pauses', async (why, words) => {
    await playing();
    render(MiniPlayer);
    render(Transport);
    phone.page.silence(why);
    await wait(100);
    expect(screen.queryByText(words)).toBeNull(); // no flash for a moment without sound
    await wait(1_000);
    expect(screen.getByText(words)).toBeInTheDocument();
    for (const button of screen.getAllByRole('button', { name: 'Pause' })) expect(button).toHaveClass('no-sound');
    phone.page.silence(null);
    await wait(100);
    expect(screen.queryByText(words)).toBeNull();
    phone.page.silence(why);
    await wait(1_000);
    await phone.toggle();
    phone.page.silence(null); // as native does in a pause
    await rest();
    expect([state().playing, screen.queryByText(words)]).toEqual([false, null]);
  });

  test('a book that loads for long after Play says so too, before it counts as playing', async () => {
    await phone.boot();
    await phone.open();
    render(MiniPlayer);
    phone.page.silence('waiting');
    await wait(1_000);
    expect(state().playing).toBe(false);
    expect(screen.getByText('Waiting for sound…')).toBeInTheDocument();
  });
});
