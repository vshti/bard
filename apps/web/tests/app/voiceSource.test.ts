/** Whose voice the page goes along with: the chosen phone over Bluetooth, or a linked device. */
import { get, writable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkedDevice } from '../../src/app/links';
import { spotOf } from '../../src/app/otherPlayer';
import { createVoiceSource } from '../../src/app/voiceSource';
import type { PairedDevice, PhoneLink, PhoneSpeech } from '../../src/platform/types';

const speech = (plays: boolean, book = 'B'): PhoneSpeech => ({ v: 1, book, file: 'f1', ms: 0, rate: 1, plays, sounds: plays });
const dev = (id: string, said: PhoneSpeech | null): LinkedDevice => ({ id, name: id, eInk: false, said, heardAt: 0 });
const PHONE: PairedDevice = { address: '00:11', name: 'Galaxy' };

function make({ bluetooth = true, chosen = PHONE as PairedDevice | null } = {}) {
  const devices = writable<LinkedDevice[]>([]);
  let hear: (s: PhoneSpeech | null) => void = () => {};
  const phone = {
    call: vi.fn(async () => {}),
    leave: vi.fn(async () => {}),
    ask: vi.fn(async () => true),
    onSpeech: (cb: typeof hear) => ((hear = cb), () => {}),
  };
  const ask = vi.fn(async () => ({ ok: true }));
  const source = createVoiceSource({ links: { devices, ask }, nameOf: (d) => d.name, phone: bluetooth ? (phone as unknown as PhoneLink) : undefined, paired: writable(chosen) });
  const said: Array<PhoneSpeech | null> = [];
  source.link.onSpeech((s) => void said.push(s));
  return { devices, phone, ask, source, said, blue: (s: PhoneSpeech | null) => hear(s), address: () => get(source.device)?.address ?? null };
}

describe('whose voice it is', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is the linked device that plays, and stays it while that one pauses', async () => {
    const t = make({ bluetooth: false });
    expect(t.address()).toBeNull();
    t.devices.set([dev('pc', speech(false))]);
    expect(t.address()).toBeNull();
    t.devices.set([dev('pc', speech(true))]);
    expect(t.address()).toBe('link:pc');
    await t.source.link.call('link:pc');
    await Promise.resolve();
    expect(t.said).toEqual([speech(true)]);
    t.devices.set([dev('pc', speech(false))]);
    expect(t.address()).toBe('link:pc');
    expect(t.said.at(-1)?.plays).toBe(false);
    expect(await t.source.link.ask({ do: 'pause' })).toBe(true);
    expect(t.ask).toHaveBeenCalledWith('pc', { do: 'pause' });
    t.devices.set([dev('pc', speech(false)), dev('tab', speech(true))]);
    expect(t.address()).toBe('link:tab');
  });

  it('says that a linked device is gone, and lets go of it after a while', async () => {
    const t = make();
    t.devices.set([dev('pc', speech(true))]);
    await t.source.link.call('link:pc');
    await Promise.resolve();
    t.devices.set([]);
    expect(t.said.at(-1)).toBeNull();
    expect(t.address()).toBe('link:pc');
    vi.advanceTimersByTime(121_000);
    expect(t.address()).toBe(PHONE.address);
  });

  it('leaves a phone that is heard over Bluetooth alone', async () => {
    const t = make();
    expect(t.address()).toBe(PHONE.address);
    await t.source.link.call(PHONE.address);
    t.blue(speech(true));
    t.devices.set([dev('phone', speech(true))]);
    expect(t.address()).toBe(PHONE.address);
    expect(t.said).toHaveLength(1);
    t.blue(null);
    t.devices.set([dev('phone', speech(true))]);
    expect(t.address()).toBe('link:phone');
  });
});

it('the place goes on between two words, and not for long', () => {
  const entry = { parts: [{ fileId: 'f0', durationMs: 10_000 }, { fileId: 'f1', durationMs: 60_000 }] };
  const d = { said: { ...speech(true), ms: 5_000, rate: 2 }, heardAt: 1_000 };
  expect(spotOf(d, entry, 2_000)).toEqual({ partIndex: 1, offsetMs: 7_000, bookMs: 17_000 });
  expect(spotOf(d, entry, 60_000)?.offsetMs).toBe(13_000);
  expect(spotOf({ ...d, said: { ...d.said, sounds: false } }, entry, 2_000)?.offsetMs).toBe(5_000);
  expect(spotOf({ ...d, said: { ...d.said, file: 'x' } }, entry, 2_000)).toBeNull();
});
