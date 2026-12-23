/**
 * Plan 3.1: the cases the Kotlin tests run too. The stand-in must do what each
 * says, and the real engine, given what the stand-in returns, must bring every
 * device to `after`.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import file from '../../fixtures/native-place.json';
import { DriveClient } from '../../../src/core/drive/driveClient';
import { entryOf, sortEntries, type OpenResult, type ProgressRecord } from '../../../src/core/sync/records';
import { driveAppDataStore } from '../../../src/core/sync/syncEngine';
import { FakeDrive } from '../../../src/dev/fakeDrive';
import type { Handoff, KeptPlace, NativeReturn } from '../../../src/platform/capacitor/bridge';
import { BOOK, Kv, PROGRESS, device, real, THREE } from '../player/placeDevices';
import { attempt, type InDrive } from './nativePart';

type Spot = { partFileId: string; partOffsetMs: number };
type Resumes = Record<'phone' | 'other', Spot | { ask: Spot[] }>;
interface Case {
  name: string;
  handoff: Handoff;
  known: NativeReturn['known'];
  listened: KeptPlace | null;
  drive: { record: ProgressRecord; version: string } | { text: string; version: string } | null | 'unreachable' | 'unauthorized';
  expect: 'write' | 'keep' | 'retry' | 'nothing';
  written: ProgressRecord | null;
  after: { followOn: Resumes; followOff: Resumes };
}
const cases = file.cases as unknown as Case[];

const inDrive = (c: Case): InDrive => {
  if (c.drive === null || typeof c.drive === 'string') return c.drive;
  return { text: 'text' in c.drive ? c.drive.text : JSON.stringify(c.drive.record), version: c.drive.version };
};

const spot = ({ partFileId, partOffsetMs }: Spot): Spot => ({ partFileId, partOffsetMs });

/** A hidden file of this text and version. */
function put(fake: FakeDrive, text: string, version: string): void {
  if (!fake.appData(PROGRESS)) fake.addFile('appDataFolder', { name: PROGRESS, text: '' });
  fake.writeAppData(PROGRESS, text);
  fake.getFileRecord(fake.appDataId(PROGRESS)!)!.modifiedTime = version;
}

/** Real timers, as answers of `fetch` take real turns; only the date stands still. */
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

test.each(cases)('$name: the native part', (c) => {
  const result = attempt(c.handoff, c.known, c.listened, inDrive(c), file.now);
  expect(result.action).toBe(c.expect);
  expect(result.action === 'write' ? result.record : null).toEqual(c.written);
});

test.each(cases.flatMap((c) => [true, false].map((follow) => ({ c, follow, name: c.name }))))(
  '$name: where both devices end, following: $follow',
  async ({ c, follow }) => {
    vi.setSystemTime(file.now);
    const fake = new FakeDrive();
    const { handoff } = c;
    let held = inDrive(c);
    if (held === 'unreachable' || held === 'unauthorized') {
      const before = { ...handoff.record!, partFileId: 'f1', partOffsetMs: 600_000, bookPositionMs: 600_000, listenedAt: handoff.base!, updatedAt: handoff.base! };
      held = { text: JSON.stringify(before), version: handoff.base! };
    }
    if (held) put(fake, held.text, held.version);

    const start = (id: string, kv: Kv) =>
      device(driveAppDataStore(new DriveClient({ getToken: async () => 't' }, fake.fetch)), id, { follow, kv });

    // The phone as the hand-over left it.
    const phoneKv = new Kv();
    const local = `progress/${BOOK}`;
    if (handoff.record) phoneKv.map.set(local, handoff.record);
    if (handoff.base) phoneKv.map.set(`syncbase/${PROGRESS}`, handoff.base);
    if (handoff.unsent) phoneKv.map.set(`syncq/${PROGRESS}`, { text: JSON.stringify(handoff.record), baseVersion: handoff.base });
    // The other device knows what it wrote itself.
    const otherKv = new Kv();
    if (held && c.drive && typeof c.drive === 'object' && 'record' in c.drive && c.drive.record.deviceId !== 'phone') {
      otherKv.map.set(local, c.drive.record);
      otherKv.map.set(`syncbase/${PROGRESS}`, held.version);
    }

    let { known } = c;
    let kept = c.listened;
    if (c.written) {
      const version = '2026-12-22T12:30:01.000Z';
      put(fake, JSON.stringify(c.written), version);
      [known, kept] = [{ record: c.written, version }, null];
    }
    const phone = start('phone', phoneKv);
    await phone.sync.takeBack({ bookId: BOOK, known, kept });
    await phone.sync.flush();

    const resumes = async (id: 'phone' | 'ipad', kv: Kv) => {
      const d = start(id, kv);
      const result = (await d.open(real(THREE))) as OpenResult;
      await d.sync.settled(5_000);
      if (!d.state().awaitingDecision) return spot({ partFileId: d.player.sources[d.player.part]!.fileId, partOffsetMs: d.player.ms });
      if (result.kind === 'conflict') return { ask: result.entries.map(spot) };
      if (result.kind !== 'other-device') throw new Error(`waits after ${result.kind}`);
      return { ask: sortEntries([entryOf(result.local!), entryOf(result.remote)]).map(spot) };
    };
    const { phone: here, other } = follow ? c.after.followOn : c.after.followOff;
    expect(await resumes('phone', phoneKv)).toEqual(here);
    expect(await resumes('ipad', otherKv)).toEqual(other);
    // The other device's look changed nothing here.
    expect(await resumes('phone', phoneKv)).toEqual(here);
  },
);
