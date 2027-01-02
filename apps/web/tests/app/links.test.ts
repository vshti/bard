// @vitest-environment jsdom
/** Linked devices over one Drive: what one plays goes on at another. */
import { get, writable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCarryOn, NoAnswerError, placeOfSpeech, type Playing } from '../../src/app/carryOn';
import { createLinks } from '../../src/app/links';
import { createTeller } from '../../src/app/teller';
import type { ControllerState } from '../../src/core/player/controller';
import type { Book, Library } from '../../src/core/types';
import type { AuthState, PhoneAsk, Silence } from '../../src/platform/types';
import { nameOfDevice } from '../../src/ui/linked';
import { Box, Net } from '../core/link/fakes';

const book = { id: 'B', title: 'The Long Hour', parts: [{ fileId: 'f1' }, { fileId: 'f2' }] } as unknown as Book;
const parts = [{ fileId: 'f1', durationMs: 60_000 }, { fileId: 'f2', durationMs: 60_000 }];

/** A player whose sound runs with the clock. */
function player() {
  const state = writable<ControllerState | null>(null);
  let at = { partIndex: 0, offsetMs: 0 };
  let since = 0;
  let playing = false;
  let id: string | null = null;
  const where = () => ({ ...at, offsetMs: at.offsetMs + (playing ? Date.now() - since : 0) });
  const set = (on: boolean): void => {
    at = where();
    since = Date.now();
    playing = on;
    state.set({ bookId: id, playing, speed: 1 } as ControllerState);
  };
  const controller = {
    get session() {
      return id === null ? null : ({ bookId: id, sources: [{ fileId: 'f1' }, { fileId: 'f2' }], undecided: false } as never);
    },
    get currentBookId() {
      return id;
    },
    exactly: where,
    playOpened: async () => set(true),
    togglePlay: async () => set(!playing),
    pausePlaying: async () => set(false),
    seekFromOutside: async (partIndex: number, offsetMs: number) => void ((at = { partIndex, offsetMs }), (since = Date.now())),
  };
  return {
    controller,
    state,
    where,
    open(partIndex: number, offsetMs: number) {
      id = 'B';
      at = { partIndex, offsetMs };
      set(false);
    },
  };
}

function device(box: Box, net: Net, id: string, { eInk = false, web = false, silence = writable<Silence | null>(null) } = {}) {
  const p = player();
  const [wanted, auth] = [writable(true), writable<AuthState>('signed-in')];
  const teller = createTeller({ controller: p.controller, state: p.state, silence, deviceId: id });
  const links = createLinks({ box, device: { id, name: id.toUpperCase() }, makePeer: net.make, teller, wanted, auth, eInk: writable(eInk), web });
  const shown: string[] = [];
  const carry = createCarryOn({
    links,
    library: writable({ books: { B: book } } as unknown as Library),
    entry: () => ({ parts }) as never,
    plays: teller.plays,
    open: async (b, at) => (p.open(parts.findIndex((x) => x.fileId === at.partFileId), at.partOffsetMs!), { kind: 'none' }),
    play: async () => void (await p.controller.playOpened()),
    show: (b) => void shown.push(b.id),
  });
  const offers: Array<Playing | null> = [];
  carry.offer.subscribe((o) => void offers.push(o));
  return { ...p, links, carry, wanted, auth, shown, offers, offer: () => get(carry.offer), stop: () => (carry.stop(), links.stop()) };
}

describe('linked devices', () => {
  beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2027, 0, 1) }));
  afterEach(() => {
    all.splice(0).forEach((d) => d.stop());
    vi.useRealTimers();
  });
  const all: Array<ReturnType<typeof device>> = [];
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  async function two(opts?: Parameters<typeof device>[3]) {
    const [box, net] = [new Box(), new Net()];
    const [pc, pad] = [device(box, net, 'pc', opts), device(box, net, 'pad')];
    all.push(pc, pad);
    await pass(30_000);
    expect(get(pad.links.devices)).toMatchObject([{ id: 'pc', name: 'PC' }]);
    return { box, net, pc, pad };
  }

  it('the website on the PC is not taken for the app there, and only the one that plays is offered', async () => {
    const { box, net, pc, pad } = await two();
    const site = device(box, net, 'site', { web: true });
    all.push(site);
    await pass(60_000);
    const seen = get(pad.links.devices);
    expect(seen.map((d) => nameOfDevice({ ...d, name: 'Windows' })).sort()).toEqual(['A browser on your PC', 'Your PC']);
    expect(get(pc.links.devices)).toHaveLength(2);
    pc.open(0, 0);
    await pc.controller.togglePlay();
    await pass(2_000);
    expect(pad.offer()).toMatchObject({ device: { id: 'pc' } });
  });

  it('what plays is offered once, and goes on at the same moment', async () => {
    const { pc, pad } = await two();
    pc.open(1, 5_000);
    await pc.controller.togglePlay();
    await pass(10_000);
    expect(pad.offer()).toMatchObject({ device: { id: 'pc' }, book });
    expect(pad.offers).toHaveLength(2);
    expect(pc.offer()).toBeNull();

    await pad.carry.here(pad.offer()!);
    await pass(0);
    expect(get(pc.state)!.playing).toBe(false);
    expect(get(pad.state)!.playing).toBe(true);
    expect(pad.where()).toEqual({ partIndex: 1, offsetMs: 15_000 });
    expect(pad.shown).toEqual(['B']);
    expect(pad.offer()).toBeNull();
    await pass(1_000);
    expect(pc.offer()).toMatchObject({ device: { id: 'pad' } });
  });

  it('put away, it stays away until that device was still for a while', async () => {
    const { pc, pad } = await two();
    pc.open(0, 0);
    await pc.controller.togglePlay();
    await pass(2_000);
    pad.carry.dismiss();
    await pass(60_000);
    await pc.controller.pausePlaying();
    await pass(60_000);
    await pc.controller.togglePlay();
    await pass(2_000);
    expect(pad.offer()).toBeNull();
    await pc.controller.pausePlaying();
    await pass(11 * 60_000);
    await pc.controller.togglePlay();
    await pass(2_000);
    expect(pad.offer()).not.toBeNull();
  });

  it('when it can’t open here, the other one plays on; when that one doesn’t answer, nothing opens', async () => {
    const { pc, pad, net } = await two();
    pc.open(0, 1_000);
    await pc.controller.togglePlay();
    await pass(2_000);
    const offer = pad.offer()!;
    const broken = createCarryOn({
      links: pad.links,
      library: writable({ books: { B: book } } as unknown as Library),
      entry: () => undefined,
      plays: writable(false),
      open: () => Promise.reject(new Error('no audio')),
      play: async () => {},
      show: () => {},
    });
    await expect(broken.here(offer)).rejects.toThrow('no audio');
    await pass(100);
    expect(get(pc.state)!.playing).toBe(true);

    pc.links.stop();
    await pass(0);
    void net;
    await expect(pad.carry.here(offer)).rejects.toThrow(NoAnswerError);
    expect(pad.shown).toEqual([]);
  });

  it('off, or signed out, nobody is told anything', async () => {
    const { pc, pad, box } = await two();
    pc.wanted.set(false);
    await pass(100);
    expect(get(pad.links.devices)).toEqual([]);
    expect(get(pc.links.devices)).toEqual([]);
    const { writes } = box;
    pad.auth.set('signed-out');
    await pass(10_000);
    const after = box.writes;
    expect(after - writes).toBeLessThanOrEqual(2); // that it has gone
    await pass(3_600_000);
    expect(box.writes).toBe(after);
  });

  it('off the screen it stays while it plays, and lets go soon after', async () => {
    const { pc, pad } = await two();
    pc.open(0, 0);
    await pc.controller.togglePlay();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await pass(5 * 60_000);
    hidden.mockRestore();
    // The iPad was hidden too, and silent.
    expect(get(pad.links.devices)).toEqual([]);
    document.dispatchEvent(new Event('visibilitychange'));
    await pass(30_000);
    expect(get(pad.links.devices)).toMatchObject([{ id: 'pc' }]);
    expect(pad.offer()).not.toBeNull();
  });

  it('asks of the player: a place, Play, and nothing in another book', async () => {
    const { pc, pad } = await two();
    pc.open(0, 0);
    await pass(5_000);
    const ask = (what: PhoneAsk) => pad.links.ask('pc', what);
    expect(await ask({ do: 'seek', book: 'B', file: 'f2', ms: 7_000 })).toMatchObject({ ok: true, said: { file: 'f2', ms: 7_000 } });
    expect(await ask({ do: 'play', book: 'B' })).toMatchObject({ ok: true, said: { plays: true } });
    expect(await ask({ do: 'play', book: 'other' })).toMatchObject({ ok: false });
    expect(await ask({ do: 'seek', book: 'B', file: 'gone', ms: 0 })).toMatchObject({ ok: false });
    expect(await pad.links.ask('nobody', { do: 'pause' })).toBeNull();
  });

  it('a silent player says so', async () => {
    const silence = writable<Silence | null>(null);
    const { pc, pad } = await two({ silence });
    pc.open(0, 0);
    await pc.controller.togglePlay();
    await pass(3_000);
    expect(get(pad.links.devices)[0]!.said).toMatchObject({ plays: true, sounds: true });
    silence.set('loading' as Silence);
    await pass(10);
    expect(get(pad.links.devices)[0]!.said).toMatchObject({ plays: true, sounds: false });
  });
});

it('a place keeps its time in the book', () => {
  expect(placeOfSpeech({ v: 1, book: 'B', file: 'f2', ms: 5_000 }, { parts } as never)).toEqual({ partFileId: 'f2', partOffsetMs: 5_000, bookPositionMs: 65_000 });
  expect(placeOfSpeech({ v: 1 }, undefined)).toBeNull();
});
