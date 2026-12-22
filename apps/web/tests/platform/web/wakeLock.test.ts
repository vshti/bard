/**
 * Plan 1.5 Task 4: the web screen lock against a fake `navigator.wakeLock`.
 * Like the browser, the fake refuses while the page is hidden and lets go of
 * every lock when the page is hidden.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScreenLock } from '../../../src/platform/web/wakeLock';

class FakeSentinel extends EventTarget {
  released = false;
  release = vi.fn(async () => this.drop());
  drop(): void {
    if (this.released) return;
    this.released = true;
    this.dispatchEvent(new Event('release'));
  }
}

class FakeDoc extends EventTarget {
  visibilityState: 'visible' | 'hidden' = 'visible';
  /** Listeners now attached, by type. */
  readonly attached = new Map<string, number>();
  private count(type: string, by: number): void {
    this.attached.set(type, (this.attached.get(type) ?? 0) + by);
  }
  // As in the browser, adding the same listener twice adds one.
  private readonly seen = new Map<string, Set<unknown>>();
  override addEventListener(type: string, fn: EventListener, opts?: boolean): void {
    const fns = this.seen.get(type) ?? new Set();
    this.seen.set(type, fns);
    if (!fns.has(fn)) this.count(type, 1);
    fns.add(fn);
    super.addEventListener(type, fn, opts);
  }
  override removeEventListener(type: string, fn: EventListener, opts?: boolean): void {
    if (this.seen.get(type)?.delete(fn)) this.count(type, -1);
    super.removeEventListener(type, fn, opts);
  }
  get gestureListeners(): number {
    return (this.attached.get('pointerup') ?? 0) + (this.attached.get('keydown') ?? 0);
  }
}

/** `held` leaves requests open until the test answers them. */
function setup(opts: { held?: boolean; userActivation?: { isActive: boolean } } = {}) {
  const doc = new FakeDoc();
  const sentinels: FakeSentinel[] = [];
  const open: Array<{ grant(): FakeSentinel; refuse(): void }> = [];
  const wakeLock = {
    request: vi.fn(function (this: unknown, _type: string): Promise<FakeSentinel> {
      if (this !== wakeLock) throw new TypeError('Illegal invocation');
      return new Promise((resolve, reject) => {
        const answer = {
          grant: () => {
            const s = new FakeSentinel();
            sentinels.push(s);
            resolve(s);
            return s;
          },
          refuse: () => reject(new DOMException('no', 'NotAllowedError')),
        };
        if (opts.held) open.push(answer);
        else if (doc.visibilityState === 'visible') answer.grant();
        else answer.refuse();
      });
    }),
  };
  const onRefused = vi.fn();
  const lock = createScreenLock({
    onRefused,
    nav: { wakeLock, userActivation: opts.userActivation } as unknown as Navigator,
    doc: doc as unknown as Document,
  });
  const show = (state: 'visible' | 'hidden'): void => {
    doc.visibilityState = state;
    if (state === 'hidden') sentinels.forEach((s) => s.drop());
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  const live = (): number => sentinels.filter((s) => !s.released).length;
  return { doc, lock, onRefused, request: wakeLock.request, sentinels, open, show, live };
}

/** Lets every settled promise run its handlers. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const unhandled = vi.fn();
beforeEach(() => {
  unhandled.mockClear();
  process.on('unhandledRejection', unhandled);
});
afterEach(async () => {
  await settle();
  process.off('unhandledRejection', unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

describe('createScreenLock', () => {
  it('asks once for a screen lock, and set(false) lets it go', async () => {
    const t = setup();
    expect(t.lock.supported).toBe(true);
    t.lock.set(true);
    t.lock.set(true);
    await settle();
    t.lock.set(true);
    await settle();
    expect(t.request).toHaveBeenCalledTimes(1);
    expect(t.request).toHaveBeenCalledWith('screen');
    expect(t.live()).toBe(1);
    t.lock.set(false);
    expect(t.live()).toBe(0);
  });

  it('dispose lets it go, and nothing asks again after that', async () => {
    const t = setup();
    t.lock.set(true);
    await settle();
    t.lock.dispose();
    expect(t.live()).toBe(0);
    t.show('hidden');
    t.show('visible');
    t.lock.set(true);
    await settle();
    expect(t.request).toHaveBeenCalledTimes(1);
  });

  it('asks again when the page becomes visible, and not while it is hidden', async () => {
    const t = setup();
    t.lock.set(true);
    await settle();
    t.show('hidden');
    await settle();
    expect(t.live()).toBe(0);
    t.lock.set(true);
    await settle();
    expect(t.request).toHaveBeenCalledTimes(1);
    t.show('visible');
    await settle();
    expect(t.request).toHaveBeenCalledTimes(2);
    expect(t.live()).toBe(1);
  });

  it('does not ask on becoming visible when it is not wanted', async () => {
    const t = setup();
    t.lock.set(true);
    await settle();
    t.lock.set(false);
    t.show('hidden');
    t.show('visible');
    await settle();
    expect(t.request).toHaveBeenCalledTimes(1);
  });

  it.each(['set(false)', 'dispose()'])('%s while a request is pending releases it when it arrives', async (how) => {
    const t = setup({ held: true });
    t.lock.set(true);
    if (how === 'dispose()') t.lock.dispose();
    else t.lock.set(false);
    t.open[0]!.grant();
    await settle();
    expect(t.sentinels[0]!.release).toHaveBeenCalledTimes(1);
    expect(t.live()).toBe(0);
  });

  it('true, false, true while a request is pending ends with that one lock', async () => {
    const t = setup({ held: true });
    t.lock.set(true);
    t.lock.set(false);
    t.lock.set(true);
    expect(t.request).toHaveBeenCalledTimes(1);
    t.open[0]!.grant();
    await settle();
    expect(t.request).toHaveBeenCalledTimes(1);
    expect(t.live()).toBe(1);
    t.lock.set(false);
    expect(t.live()).toBe(0);
  });

  it('true, false, true with a lock held never has two', async () => {
    const t = setup();
    t.lock.set(true);
    await settle();
    t.lock.set(false);
    t.lock.set(true);
    await settle();
    expect(t.sentinels).toHaveLength(2);
    expect(t.live()).toBe(1);
  });

  it('a refusal while visible is reported once, and only a new set(true) asks again', async () => {
    const t = setup({ held: true });
    t.lock.set(true);
    t.open[0]!.refuse();
    await settle();
    expect(t.onRefused).toHaveBeenCalledTimes(1);
    t.show('hidden');
    t.show('visible');
    await settle();
    expect(t.request).toHaveBeenCalledTimes(1);
    t.lock.set(true);
    expect(t.request).toHaveBeenCalledTimes(2);
  });

  it('a refusal nobody waits for any more is not reported', async () => {
    const t = setup({ held: true });
    t.lock.set(true);
    t.lock.set(false);
    t.open[0]!.refuse();
    await settle();
    expect(t.onRefused).not.toHaveBeenCalled();
  });

  it('a refusal because the page was hidden is not reported; it asks again when visible', async () => {
    const t = setup({ held: true });
    t.lock.set(true);
    t.show('hidden');
    t.open[0]!.refuse();
    await settle();
    expect(t.onRefused).not.toHaveBeenCalled();
    t.show('visible');
    expect(t.request).toHaveBeenCalledTimes(2);
  });

  it('asks again when the page was hidden and shown before the refusal arrived', async () => {
    const t = setup({ held: true });
    t.lock.set(true);
    t.show('hidden');
    t.show('visible');
    expect(t.request).toHaveBeenCalledTimes(1);
    t.open[0]!.refuse();
    await settle();
    expect(t.onRefused).not.toHaveBeenCalled();
    expect(t.request).toHaveBeenCalledTimes(2);
    t.open[1]!.grant();
    await settle();
    expect(t.live()).toBe(1);
  });

  it('asks again when the page was hidden and shown and the lock arrives already released', async () => {
    const t = setup({ held: true });
    t.lock.set(true);
    const s = t.open[0]!.grant();
    s.drop();
    t.show('hidden');
    t.show('visible');
    await settle();
    expect(t.request).toHaveBeenCalledTimes(2);
  });

  it('a system that lets go while visible is not asked in a loop', async () => {
    const t = setup();
    t.lock.set(true);
    await settle();
    t.sentinels[0]!.drop();
    await settle();
    expect(t.request).toHaveBeenCalledTimes(1);
    expect(t.onRefused).not.toHaveBeenCalled();
    t.show('hidden');
    t.show('visible');
    await settle();
    expect(t.live()).toBe(1);
  });

  it('a lock that was let go without a release event does not count as held', async () => {
    const t = setup();
    t.lock.set(true);
    await settle();
    t.sentinels[0]!.released = true; // WebKit can skip the event
    t.show('visible');
    await settle();
    expect(t.request).toHaveBeenCalledTimes(2);
    expect(t.live()).toBe(1);
  });

  it('a release that fails is ignored', async () => {
    const t = setup();
    t.lock.set(true);
    await settle();
    t.sentinels[0]!.release.mockRejectedValueOnce(new Error('gone'));
    t.lock.set(false);
    await settle();
  });

  describe('refused without a recent tap (R20: WebKit)', () => {
    /** One request, refused while nothing had been tapped. */
    async function refusedUntapped() {
      const userActivation = { isActive: false };
      const t = setup({ held: true, userActivation });
      t.lock.set(true);
      t.open[0]!.refuse();
      await settle();
      const gesture = (type: 'pointerup' | 'keydown', active = true): void => {
        userActivation.isActive = active;
        t.doc.dispatchEvent(new Event(type));
      };
      return { ...t, userActivation, gesture };
    }

    it.each(['pointerup', 'keydown'] as const)('is not reported; the next %s gets the lock', async (type) => {
      const t = await refusedUntapped();
      expect(t.onRefused).not.toHaveBeenCalled();
      expect(t.request).toHaveBeenCalledTimes(1);
      t.gesture(type);
      expect(t.request).toHaveBeenCalledTimes(2);
      t.open[1]!.grant();
      await settle();
      expect(t.live()).toBe(1);
      expect(t.doc.gestureListeners).toBe(0);
    });

    it('a refusal after a tap is reported, and leaves no listeners', async () => {
      const t = await refusedUntapped();
      t.gesture('pointerup');
      t.open[1]!.refuse();
      await settle();
      expect(t.onRefused).toHaveBeenCalledTimes(1);
      expect(t.doc.gestureListeners).toBe(0);
    });

    it('a key that does not count as a gesture leaves it waiting, with one set of listeners', async () => {
      const t = await refusedUntapped();
      t.gesture('keydown', false);
      t.open[1]!.refuse();
      await settle();
      expect(t.onRefused).not.toHaveBeenCalled();
      expect(t.doc.gestureListeners).toBe(2);
    });

    it('a tap while the request was open is not missed', async () => {
      const userActivation = { isActive: false };
      const t = setup({ held: true, userActivation });
      t.lock.set(true);
      userActivation.isActive = true;
      t.doc.dispatchEvent(new Event('pointerup'));
      t.open[0]!.refuse();
      await settle();
      expect(t.onRefused).not.toHaveBeenCalled();
      expect(t.request).toHaveBeenCalledTimes(2);
    });

    it.each(['set(false)', 'dispose()'])('%s stops waiting', async (how) => {
      const t = await refusedUntapped();
      expect(t.doc.gestureListeners).toBe(2);
      if (how === 'dispose()') t.lock.dispose();
      else t.lock.set(false);
      expect(t.doc.gestureListeners).toBe(0);
      t.gesture('pointerup');
      expect(t.request).toHaveBeenCalledTimes(1);
    });

    it('does not ask while the page is hidden', async () => {
      const t = await refusedUntapped();
      t.show('hidden');
      t.gesture('keydown');
      expect(t.request).toHaveBeenCalledTimes(1);
    });
  });

  it('without the API it is unsupported and set does nothing', async () => {
    const onRefused = vi.fn();
    const doc = new FakeDoc();
    const lock = createScreenLock({ onRefused, nav: {} as Navigator, doc: doc as unknown as Document });
    expect(lock.supported).toBe(false);
    lock.set(true);
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    lock.dispose();
    expect(onRefused).not.toHaveBeenCalled();
  });
});
