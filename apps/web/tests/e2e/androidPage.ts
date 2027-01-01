/**
 * Plan 3.1 Task 11: the phone behind the screens, in the page itself: `FakeNative` with its player, and a `FakeDrive`
 * with the demo library. `installPhone` in `android.spec.ts` puts it behind Capacitor's own bridge. Served by the dev
 * server for that test only; no build has it.
 */
import { FAKE_DRIVE_URL } from '../../src/dev/androidDemo';
import { buildDemoEbooks, buildDemoTree, DEMO_AUDIO, type DemoAudio } from '../../src/dev/demoLibrary';
import { FakeDrive, MY_DRIVE_ID } from '../../src/dev/fakeDrive';
import { FakeBard, newAccount } from '../fakes/fakeBard';
import { FakeNative, SharedPlayer } from '../fakes/fakeNative';

const bytesOf = async (url: string): Promise<Uint8Array> => new Uint8Array(await (await fetch(url)).arrayBuffer());

/** `FakeBard` answers in tasks, by Node's name for them. */
const { port1, port2 } = new MessageChannel();
const tasks: Array<() => void> = [];
port1.onmessage = () => tasks.shift()!();
Object.assign(globalThis, {
  setImmediate: (task: () => void) => {
    tasks.push(task);
    port2.postMessage(null);
  },
});

/** `ebooks`: their folder lies beside that of the audiobooks. It takes a moment to make them. */
export async function startPhone(signedIn: boolean, ebooks = false) {
  const audio = new Map<DemoAudio, Uint8Array>();
  for (const name of DEMO_AUDIO) audio.set(name, await bytesOf(`/demo/audio/${name}`));
  const cover = await bytesOf('/icons/icon-192.png');
  const sizes = Object.fromEntries([...audio].map(([n, b]) => [n, b.length])) as Record<DemoAudio, number>;
  const { tree, audioFor, coverHues, others } = buildDemoTree(sizes, () => cover.length);
  const bytes = new Map([...others, ...[...audioFor].map(([fileId, name]) => [fileId, audio.get(name)!] as const)]);
  for (const fileId of coverHues.keys()) bytes.set(fileId, cover);
  const trees = ebooks ? [tree, await buildDemoEbooks(bytes, async () => cover)] : [tree];
  const drive = new FakeDrive({ tree: trees, bytes });
  for (const { id } of trees) drive.getFileRecord(id)!.parents = ['root', MY_DRIVE_ID];
  const putAppData = (name: string, text: string): void => {
    if (drive.appData(name)) drive.writeAppData(name, text);
    else drive.addFile('appDataFolder', { name, text });
  };

  const native = new FakeNative(new SharedPlayer(), { appData: (name) => drive.appData(name), putAppData });
  // The app starts anew after a sign-in, and the phone still knows of it then.
  const kept = (name: string, first: boolean) => ({
    get: () => (sessionStorage.getItem(name) ?? String(first)) === 'true',
    set: (now: boolean) => sessionStorage.setItem(name, String(now)),
  });
  const account = Object.defineProperties(newAccount(), { signedIn: kept('signed-in', signedIn), old: kept('old', false) });
  if (!signedIn || account.old) account.key = null;
  const bard = new FakeBard(native, account);
  /** What the app asks of the address of the fake Drive. */
  const request = (url: string, init?: RequestInit): Promise<Response> =>
    drive.fetch(url.replace(FAKE_DRIVE_URL, 'https://www.googleapis.com'), init);
  return { drive, native, bard, request };
}
export type PagePhone = Awaited<ReturnType<typeof startPhone>>;
