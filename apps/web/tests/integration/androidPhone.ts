/**
 * Plan 3.1: a phone with the real app on the real Android platform (`createAndroidPlatform`); Drive and the native
 * side are scripted. The caller fakes the timers.
 */
import { get } from 'svelte/store';
import { vi } from 'vitest';
import type { ProgressRecord } from '../../src/core/sync/records';
import { createAndroidPlatform } from '../../src/platform/capacitor/platform';
import { library, resetAppContext } from '../../src/ui/stores/app';
import { Kv } from '../core/player/placeDevices';
import { FakeBard, newAccount } from '../fakes/fakeBard';
import { FakeNative, SharedPlayer } from '../fakes/fakeNative';
import { BOOK, bootDevice, type Device } from './devices';
import type { FakeDrive } from './fakeDrive';
import type { BootedApp } from './harness';

export class Phone {
  readonly kv = new Kv();
  readonly player = new SharedPlayer();
  readonly native: FakeNative;
  readonly account = newAccount();
  app!: BootedApp;
  page!: FakeBard;
  /** Pages that asked to start anew. */
  restarts = 0;
  /** Requests to Drive: method and token. */
  requests: string[] = [];

  constructor(readonly drive: FakeDrive) {
    this.native = new FakeNative(this.player, drive);
  }

  async boot(before: (page: FakeBard) => void = () => {}): Promise<void> {
    const page = (this.page = new FakeBard(this.native, this.account));
    if (!this.native.onScreenNow) this.native.showAgain(); // the start of the activity comes first
    before(page);
    const never = new Promise<never>(() => {});
    const while_ = <A extends unknown[], T>(fn: (...a: A) => Promise<T>) => (...a: A) => (page.dead ? never : fn(...a));
    const { kv, drive } = this;
    const store = { get: while_(kv.get), set: while_(kv.set), del: while_(kv.del), keys: while_(kv.keys) };
    const fetch = while_(async (input: RequestInfo | URL, init?: RequestInit) => {
      this.requests.push(`${init?.method ?? 'GET'} ${new Headers(init?.headers).get('Authorization')}`);
      return drive.fetch(input, init);
    });
    const online = new Proxy(drive, {
      get: (d, k) => {
        const value: unknown = Reflect.get(d, k, d);
        return k === 'fetch' ? fetch : typeof value === 'function' ? value.bind(d) : value;
      },
    });
    this.app = await bootDevice(online, { kv: store, name: 'phone' } as unknown as Device, {
      platform: createAndroidPlatform(page, () => void this.restarts++),
      ownPlayer: true,
      settings: { followLastPosition: true },
    });
    await rest();
  }
  /** Android ends the page. The service and its sound go on. */
  kill(): void {
    this.page.end();
    resetAppContext();
  }
  get ctx() {
    return this.app.ctx;
  }
  local = () => this.kv.map.get(`progress/${BOOK}`) as ProgressRecord;
  async open(id = BOOK): Promise<void> {
    await this.ctx.openBook(get(library).books[id]!);
    await rest();
  }
  async toggle(): Promise<void> {
    await this.ctx.controller.togglePlay();
    await rest();
  }
  async leave(): Promise<void> {
    this.native.leaveScreen();
    await rest();
  }
  async comeBack(): Promise<void> {
    this.native.showAgain();
    await rest();
  }
}

/** `ms` pass; the bridge needs real turns in between. */
export async function wait(ms: number): Promise<void> {
  const steps = Math.min(40, Math.max(10, Math.ceil(ms / 500)));
  for (let i = 0; i < steps; i++) {
    await vi.advanceTimersByTimeAsync(Math.floor((ms * (i + 1)) / steps) - Math.floor((ms * i) / steps));
    for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setImmediate(resolve));
  }
}
export const rest = (): Promise<void> => wait(50);
