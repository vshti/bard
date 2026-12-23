/**
 * R21: Drive can hold later listening of this very device than the copy here:
 * the native part sent a place it could not store, and the process ended. The
 * later place stays, and the other one is where Undo goes.
 *
 * That compares times, so every time written here must be later than all this
 * device knows for the book (R17), or real listening would be dropped by it.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { KeptPlace } from '../../../src/platform/capacitor/bridge';
import type { ProgressRecord } from '../../../src/core/sync/records';
import { BOOK, Drive, MIN, PROGRESS, START, THREE, at, device, real, savedAt, settle } from '../player/placeDevices';

const iso = (min: number) => new Date(START + min * MIN).toISOString();

/** An upload arrives, but its answer doesn't. */
class LossyDrive extends Drive {
  loseAnswers = false;
  constructor() {
    super();
    const put = this.put;
    this.put = async (name, text) => {
      const answer = await put(name, text);
      if (this.loseAnswers) throw new TypeError('Failed to fetch');
      return answer;
    };
  }
}

let drive: LossyDrive;
beforeEach(() => {
  vi.useFakeTimers();
  at(0);
  drive = new LossyDrive();
});
afterEach(() => vi.useRealTimers());

const place = (file: number, min: number) => ({
  partFileId: THREE[file]!,
  partOffsetMs: min * MIN,
  bookPositionMs: (file * 60 + min) * MIN,
});
const later = (change: Partial<ProgressRecord> = {}): ProgressRecord => ({
  schemaVersion: 1,
  bookId: BOOK,
  ...place(1, 30),
  speed: 1,
  finished: false,
  updatedAt: iso(20),
  listenedAt: iso(20),
  deviceId: 'phone',
  deviceName: 'phone',
  ...change,
});

/**
 * Drive had f1@10. The phone was heard at f1@40 (minute 10, all that is on
 * disk), then at f2@30 (minute 20), which it sent. At minute 60 f1@40 comes back.
 */
async function phone({ inDrive = {}, kept = {}, follow = true }: { inDrive?: Partial<ProgressRecord>; kept?: Partial<KeptPlace>; follow?: boolean } = {}) {
  const d = device(drive, 'phone', { follow });
  await d.sync.save({ bookId: BOOK, ...place(0, 10), speed: 1, finished: false });
  await d.sync.flush();
  const base = drive.files.get(PROGRESS)!.version;
  await drive.put(PROGRESS, JSON.stringify(later(inDrive)));
  at(60);
  d.net.offline = true;
  await d.sync.takeBack({ bookId: BOOK, known: null, kept: { ...place(0, 40), speed: 1, finished: false, listenedAt: iso(10), base, ...kept } });
  await settle();
  d.net.offline = false;
  return d;
}

describe('later listening of this device in Drive', () => {
  for (const first of ['flush', 'open'] as const) {
    test(`stays, and Undo goes to the place here, with ${first} first`, async () => {
      const d = await phone();
      if (first === 'flush') await d.sync.flush();
      expect(savedAt(drive.record())).toBe('f2@30');
      await d.open(real(THREE));
      await settle();
      await d.sync.flush();
      expect([d.player.where(), savedAt(d.local()), savedAt(drive.record())]).toEqual(['f2@30', 'f2@30', 'f2@30']);
      expect(d.moved()!.previous).toMatchObject(place(0, 40));
      at(61);
      await d.controller.undoMove();
      await settle();
      await d.sync.flush();
      expect([d.player.where(), savedAt(drive.record())]).toEqual(['f1@40', 'f1@40']);
    });
  }

  test('a flush with the book open goes there at once', async () => {
    const d = await phone();
    d.net.offline = true;
    await d.open(real(THREE));
    expect(d.player.where()).toBe('f1@40');
    d.net.offline = false;
    await d.sync.flush();
    await settle();
    expect(d.player.where()).toBe('f2@30');
    expect(d.moved()!.previous).toMatchObject(place(0, 40));
  });

  test('a player that plays on is later than both', async () => {
    const d = await phone();
    d.net.offline = true;
    await d.open(real(THREE));
    await d.controller.togglePlay();
    d.player.hear(0, 45);
    d.net.offline = false;
    await d.sync.flush();
    await settle();
    d.player.hear(0, 50);
    d.player.pause();
    await settle();
    await d.sync.flush();
    expect([d.player.where(), savedAt(drive.record())]).toEqual(['f1@50', 'f1@50']);
  });

  for (const answer of ['there', 'here'] as const) {
    test(`is asked about when the user wants that: ${answer}`, async () => {
      const d = await phone({ follow: false });
      await d.sync.flush();
      expect(savedAt(drive.record())).toBe('f2@30');
      await d.open(real(THREE));
      const q = d.asked()!;
      if (q.kind !== 'other-device') throw new Error(q.kind);
      await d.answer(answer === 'there' ? q.remote : q.local);
      await settle();
      await d.sync.flush();
      await d.sync.flush();
      await settle();
      const where = answer === 'there' ? 'f2@30' : 'f1@40';
      expect([d.player.where(), savedAt(drive.record()), d.asked()]).toEqual([where, where, null]);
    });
  }

  test('30 s or less apart, the later time stays, and nothing is asked', async () => {
    const near = { partFileId: 'f1', partOffsetMs: 40 * MIN + 20_000, bookPositionMs: 40 * MIN + 20_000 };
    for (const first of ['flush', 'open'] as const) {
      drive.files.clear();
      const d = await phone({ inDrive: near });
      if (first === 'flush') await d.sync.flush();
      const result = await d.sync.open(BOOK);
      await d.sync.flush();
      expect(result).toMatchObject({ kind: 'ok', record: { ...near, listenedAt: iso(20) } });
      expect(drive.record()).toMatchObject({ ...near, listenedAt: iso(20) });
      expect(d.local()).toMatchObject({ ...near, listenedAt: iso(20) });
      at(0);
    }
  });

  test('a question it is part of keeps all its places', async () => {
    const ipad = { ...place(2, 5), deviceId: 'ipad', deviceName: 'ipad', listenedAt: iso(15) };
    const d = await phone({ inDrive: { pendingConflict: [ipad] } });
    await d.sync.flush();
    const record = drive.record();
    expect(savedAt(record)).toBe('f2@30');
    expect(record.pendingConflict!.map((e) => e.partOffsetMs / MIN)).toEqual([5, 40]);
  });

  test('at equal times what is queued here goes, as it can be a mark', async () => {
    const d = await phone({ kept: { finished: true, listenedAt: iso(20) } });
    await d.sync.flush();
    expect(drive.record()).toMatchObject({ ...place(0, 40), finished: true });
  });

  for (const first of ['flush', 'open'] as const) {
    test(`a finished mark on the place here goes on top of it, with ${first} first`, async () => {
      const d = await phone();
      d.net.offline = true;
      await d.sync.setFinished(BOOK, true);
      d.net.offline = false;
      if (first === 'flush') {
        await d.sync.flush();
        expect(drive.record()).toMatchObject({ ...place(1, 30), finished: true, listenedAt: iso(20) });
      }
      await d.open(real(THREE));
      await settle();
      await d.sync.flush();
      expect(drive.record()).toMatchObject({ ...place(1, 30), finished: true, listenedAt: iso(20) });
      expect(d.local()).toMatchObject({ ...place(1, 30), finished: true });
      expect(d.moved()!.previous).toMatchObject(place(0, 40));
    });
  }

  test('a mark alone goes on top of it', async () => {
    const d = device(drive, 'phone');
    await d.sync.save({ bookId: BOOK, ...place(0, 10), speed: 1, finished: false });
    await d.sync.flush();
    d.net.offline = true;
    await d.sync.setFinished(BOOK, true);
    d.net.offline = false;
    await drive.put(PROGRESS, JSON.stringify(later()));
    await d.sync.flush();
    expect(drive.record()).toMatchObject({ ...place(1, 30), finished: true, listenedAt: iso(20) });
  });

  test('with nothing to send, it simply is the place', async () => {
    const d = device(drive, 'phone');
    await d.sync.save({ bookId: BOOK, ...place(0, 10), speed: 1, finished: false });
    await d.sync.flush();
    // Written before the copy here was, by a clock that was set back since.
    await drive.put(PROGRESS, JSON.stringify(later({ updatedAt: iso(-90) })));
    expect(await d.sync.open(BOOK)).toMatchObject({ kind: 'ok', record: place(1, 30) });
  });
});

describe('listening after the clock was set back, when the answer to an upload was lost', () => {
  for (const restarted of [false, true]) {
    test(`goes to Drive${restarted ? ', also after a restart' : ''}`, async () => {
      let d = device(drive, 'pc');
      await d.open(real(THREE));
      drive.loseAnswers = true;
      await d.hear(1, 30);
      expect(savedAt(drive.record())).toBe('f2@30');
      drive.loseAnswers = false;
      at(-24 * 60);
      if (restarted) {
        d = device(drive, 'pc', { kv: d.kv });
        d.net.offline = true;
        await d.open(real(THREE));
        d.net.offline = false;
      }
      await d.hear(0, 5); // back in the book too
      await d.sync.flush();
      await settle();
      expect([d.player.where(), savedAt(d.local()), savedAt(drive.record())]).toEqual(['f1@5', 'f1@5', 'f1@5']);
      expect(d.moved()).toBeNull();
    });
  }

  test('a choice made then goes to Drive too', async () => {
    const d = device(drive, 'pc');
    await d.open(real(THREE));
    drive.loseAnswers = true;
    await d.hear(1, 30);
    drive.loseAnswers = false;
    at(-24 * 60);
    await d.sync.resolve(BOOK, place(0, 5));
    await d.sync.flush();
    expect(savedAt(drive.record())).toBe('f1@5');
  });

  /** One device: whatever its clock and connection do, Drive ends with the last place, and nothing moves the player. */
  test('random lives of one device end where it was last heard', async () => {
    for (let seed = 1; seed <= Number(process.env.SIM_RUNS ?? 300); seed++) {
      let x = seed;
      const int = (n: number): number => {
        x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff;
        return (x >> 8) % n;
      };
      const log: string[] = [];
      drive = new LossyDrive();
      let min = 0;
      at(min);
      let d = device(drive, 'pc');
      await d.open(real(THREE));
      let last = '';
      for (let step = 0; step < 25; step++) {
        const op = int(7);
        min += op === 0 ? -int(3000) : int(90);
        at(min);
        drive.loseAnswers = int(3) === 0;
        d.net.offline = int(4) === 0;
        if (op === 1) {
          log.push('restart');
          d.net.offline = true;
          d = device(drive, 'pc', { kv: d.kv });
          d.net.offline = int(2) === 0;
          await d.open(real(THREE));
        } else if (op === 2) {
          await d.sync.setFinished(BOOK, int(2) === 0, 'f1');
        } else if (op === 3) {
          await d.controller.recheck();
        } else {
          const [part, to] = [int(3), 1 + int(58)];
          await d.hear(part, to);
          last = `${THREE[part]}@${to}`;
        }
        await settle();
        log.push(`${op} at ${min}: ${last}, offline ${d.net.offline}, lost ${drive.loseAnswers}`);
        if (last) expect(d.player.where(), `seed ${seed}\n${log.join('\n')}`).toBe(last);
        expect(d.moved(), `seed ${seed}`).toBeNull();
      }
      if (!last) continue;
      drive.loseAnswers = d.net.offline = false;
      await d.sync.flush();
      await settle();
      expect(savedAt(drive.record()), `seed ${seed}\n${log.join('\n')}`).toBe(last);
    }
  });
});
