/** Keys from one linked device for another: only after a yes there, and only those that were asked for. */
import { get, writable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeyShare, type SharedKey } from '../../src/app/keyShare';
import type { LinkedDevice } from '../../src/app/links';
import type { Word } from '../../src/core/link/talk';

const dev = (id: string): LinkedDevice => ({ id, name: id, eInk: false, said: null, heardAt: 0 });
type Hear = (id: string, word: Word) => void;

/** Two devices with a line between them. */
function two(pcHas: SharedKey[]) {
  const hear: Record<string, Hear> = {};
  const sent: Word[] = [];
  const side = (me: string, other: string, has: SharedKey[]) => {
    const devices = writable<LinkedDevice[]>([]);
    const send = (id: string, word: Word) => (id === other && get(devices).length ? (sent.push(word), hear[other]?.(me, word), true) : false);
    const share = createKeyShare({ links: { devices, send, onWord: (cb) => ((hear[me] = cb), () => {}) }, has: writable(has), read: async (k) => `${me}'s ${k}` });
    return { share, devices };
  };
  const pc = side('pc', 'boox', pcHas);
  const boox = side('boox', 'pc', []);
  pc.devices.set([dev('boox')]);
  boox.devices.set([dev('pc')]);
  pc.devices.set([]);
  pc.devices.set([dev('boox')]);
  return { pc, boox, hear, sent };
}

describe('keys for another device', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('go over after a yes', async () => {
    const { pc, boox } = two(['google', 'gemini']);
    expect(get(boox.share.offers)).toEqual({ pc: ['google', 'gemini'] });
    const given = boox.share.ask('pc', ['google', 'claude']);
    expect(get(pc.share.asked)).toMatchObject({ device: { id: 'boox' }, keys: ['google'] });
    await pc.share.answer(true);
    expect(await given).toEqual({ google: "pc's google" });
    expect(get(pc.share.asked)).toBeNull();
  });

  it('stay after a no, and when nobody answers', async () => {
    const { pc, boox, sent } = two(['gemini']);
    const given = boox.share.ask('pc', ['gemini']);
    await pc.share.answer(false);
    expect(await given).toBeNull();
    const later = boox.share.ask('pc', ['gemini']);
    vi.advanceTimersByTime(121_000);
    expect(await later).toBeNull();
    await pc.share.answer(true); // too late
    expect(JSON.stringify(sent)).not.toContain("pc's");
  });

  it('are not taken when nobody asked for them, nor from somebody else', async () => {
    const { pc, boox, hear } = two(['gemini']);
    hear.boox!('pc', { t: 'keys', n: 1, keys: { gemini: 'evil' } });
    const given = boox.share.ask('pc', ['gemini']);
    hear.boox!('other', { t: 'keys', n: 1, keys: { gemini: 'evil' } });
    hear.boox!('pc', { t: 'keys', n: 7, keys: { gemini: 'evil' } });
    await pc.share.answer(true);
    expect(await given).toEqual({ gemini: "pc's gemini" });
  });

  it('a device that has none says no by itself', async () => {
    const { pc, boox } = two([]);
    expect(await boox.share.ask('pc', ['google'])).toBeNull();
    expect(get(pc.share.asked)).toBeNull();
  });
});
