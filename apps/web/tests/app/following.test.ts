/** A phone reads a narrated ebook aloud, and the page on an e-reader goes along: two devices over one Drive, and a line between them. */
import { writable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFollowing } from '../../src/app/following';
import type { PhoneState } from '../../src/app/voice';
import type { PairedDevice, PhoneAsk, PhoneLink, PhoneSpeech } from '../../src/platform/types';
import { BOOK, Drive, START } from '../core/player/placeDevices';
import { filed, listen, n, PAGE, voiceDevice } from './voiceDevice';

let drive: Drive;
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  drive = new Drive();
});
const ends: Array<() => void> = [];
afterEach(() => {
  ends.splice(0).forEach((end) => end());
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const PHONE: PairedDevice = { address: '00:11', name: 'Galaxy' };
type Device = ReturnType<typeof voiceDevice>;

/** Bluetooth between the two: the phone says what its player does, as `Teller.kt` does. */
function line(phone: Device) {
  const asked: PhoneAsk[] = [];
  let hear: (s: PhoneSpeech | null) => void = () => {};
  let isUp = false;
  const self = {
    asked,
    near: true,
    /** It hears what is asked, and does nothing. */
    deaf: false,
    called: null as string | null,
    mute: false,
    speech(): PhoneSpeech {
      const s = phone.state();
      phone.player.where(); // up to this moment
      const { part, ms } = phone.player;
      if (phone.controller.currentBookId !== BOOK) return { v: 1 };
      return { v: 1, book: BOOK, file: n.parts.parts[part]!.fileId, ms, rate: s.speed, plays: s.playing, sounds: s.playing, device: 'phone', at: Date.now() };
    },
    say(said: PhoneSpeech | null = self.speech()) {
      hear(said);
    },
    tick() {
      if (self.mute) return;
      const now = self.near && self.called !== null;
      if (now) self.say();
      else if (isUp) hear(null);
      isUp = now;
    },
  };
  const every = setInterval(self.tick, 1000);
  const stop = phone.controller.state.subscribe(() => queueMicrotask(self.tick));
  ends.push(() => (clearInterval(every), stop()));
  const link: PhoneLink = {
    look: async () => ({ state: 'on', tells: false, paired: [PHONE] }),
    allow: async () => true,
    setTells: async () => {},
    call: async (address) => void (self.called = address),
    leave: async () => void (self.called = null),
    async ask(what) {
      if (!self.near || self.called === null) return false;
      asked.push(what);
      if (self.deaf) return true;
      if (what.do === 'pause') await phone.controller.pausePlaying();
      if (what.do === 'play') phone.player.handlers.play();
      if (what.do === 'seek') phone.player.handlers.seekTo(what.ms, n.parts.parts.findIndex((p) => p.fileId === what.file));
      await Promise.resolve();
      self.tick();
      return true;
    },
    onSpeech: (cb) => ((hear = cb), () => (hear = () => {})),
    openSettings: async () => {},
  };
  return { ...{ link }, self };
}

/** The phone reads from this page on, with its own screen closed; the e-reader has the book open. */
async function pair(chapter = 1, unit = 0, { offline = false, open = true, chosen = PHONE as PairedDevice | null } = {}) {
  const phone = voiceDevice(drive, 'phone');
  await phone.read();
  await pass(1000);
  await phone.turn(chapter, unit);
  await pass(1000);
  const { link, self } = line(phone);
  const voicePhone = writable(chosen);
  const pauseOwn = vi.fn();
  let own!: Device;
  const boox = (own = voiceDevice(drive, 'boox', {
    around: (voice) => {
      const following = createFollowing({ own: voice, link, phone: voicePhone, reading: { narrationOf: async () => n, heard: () => n }, plays: () => own?.playing() ?? false, pauseOwn });
      ends.push(() => following.stop());
      return following;
    },
  }));
  boox.net.offline = offline;
  let state!: PhoneState;
  boox.voice.phone!.state.subscribe((s) => (state = s));
  // The page goes along, as the reader does it.
  boox.voice.state.subscribe((s) => {
    const p = s.sentence?.place;
    if (s.playing && p && !(boox.page().chapter === p.chapter && p.unit >= boox.page().unit && p.unit < boox.page().unit + PAGE)) boox.look(p.chapter, Math.floor(p.unit / PAGE) * PAGE);
  });
  if (open) await boox.read();
  await pass(1000);
  return { phone, boox, wire: self, voicePhone, pauseOwn, phoneState: () => state };
}
/** The sentence that the phone is at. */
const spoken = (phone: Device): number => n.at(phone.player.part, phone.player.ms)!.index;

describe('the page goes along with the phone', () => {
  it('turns to the page that is spoken, sentence by sentence, and stores nothing here', async () => {
    const { phone, boox, wire, phoneState } = await pair();
    expect(wire.called).toBe(PHONE.address);
    expect(boox.state()).toMatchObject({ playing: false });
    await listen(phone);
    await pass(100);
    expect(phoneState()).toMatchObject({ name: 'Galaxy', follows: true, offers: null });
    expect(boox.state().playing).toBe(true);
    for (let i = 0; i < 45; i++) {
      await pass(1000);
      expect(boox.state().sentence?.index).toBe(spoken(phone));
    }
    expect(boox.page()).toEqual({ chapter: 1, unit: PAGE });
    expect(boox.local()?.deviceId).not.toBe('boox');
    expect(drive.record().deviceId).toBe('phone');
  });

  it('goes on by its own clock between two words of the phone, and waits when it falls silent', async () => {
    const { phone, boox, wire } = await pair();
    await listen(phone);
    await pass(100);
    wire.mute = true;
    const from = boox.state().sentence!.index;
    await pass(3950);
    expect(boox.state().sentence!.index - from).toBeLessThanOrEqual(1);
    await pass(30_000);
    expect(boox.state().sentence!.index - from).toBeLessThanOrEqual(1);
  });

  it('without a chosen phone nobody is called, and nothing is asked of Bluetooth', async () => {
    const { phone, boox, wire, voicePhone } = await pair(1, 0, { chosen: null });
    await listen(phone);
    await pass(2000);
    expect(wire.called).toBeNull();
    expect(boox.state().playing).toBe(false);
    voicePhone.set(PHONE);
    await pass(2000);
    expect(boox.state().playing).toBe(true);
    voicePhone.set(null);
    await pass(2000);
    expect(wire.called).toBeNull();
    expect(boox.state().playing).toBe(false);
  });

  it('hangs up when the book closes, and calls again with the next', async () => {
    const { phone, boox, wire } = await pair();
    await listen(phone);
    await pass(1000);
    boox.close();
    await pass(100);
    expect(wire.called).toBeNull();
    await boox.read();
    await pass(2000);
    expect(boox.state()).toMatchObject({ playing: true, sentence: { index: spoken(phone) } });
  });

  it('another book on the phone is none of this page’s business', async () => {
    const { boox, wire, phoneState } = await pair();
    wire.say({ v: 1, book: 'other', file: 'x', ms: 0, plays: true, sounds: true, rate: 1, device: 'phone', at: 1 });
    await pass(100);
    expect(boox.state().playing).toBe(false);
    expect(phoneState()).toMatchObject({ follows: false, offers: null });
  });
});

describe('the place', () => {
  it('is where the phone paused: also without a connection, after the book was closed', async () => {
    const { phone, boox } = await pair(1, 0, { offline: true });
    await listen(phone);
    await pass(60_000);
    await phone.controller.pausePlaying();
    await pass(100);
    const at = n.at(phone.player.part, phone.player.ms)!.place;
    expect(boox.state().playing).toBe(false);
    boox.close();
    await pass(100);
    await boox.read();
    await pass(1000);
    expect(boox.page()).toEqual({ chapter: 1, unit: Math.floor(at.unit / PAGE) * PAGE });
  });

  it('a page turned after that is no question once both have a connection', async () => {
    const { phone, boox } = await pair(1, 0, { offline: true });
    await listen(phone);
    await pass(60_000);
    await phone.controller.pausePlaying();
    await pass(5000);
    await boox.turn(1, 3000);
    await pass(5000);
    boox.net.offline = false;
    await pass(120_000);
    expect(boox.placeState()).toEqual({ drive: 'asked', bar: null });
    expect(drive.record()).toMatchObject({ deviceId: 'boox', partOffsetMs: filed(1, 3000).partOffsetMs });
    expect(phone.asked()).toBeNull();
  });

  it('the phone reads on alone: the page comes along later, without a question', async () => {
    const { phone, boox, wire } = await pair(1, 0, { offline: true });
    await listen(phone);
    await pass(10_000);
    wire.near = false;
    await pass(2000);
    expect(boox.state().playing).toBe(false);
    boox.close();
    await pass(180_000);
    await phone.controller.pausePlaying();
    await pass(1000);
    boox.net.offline = false;
    await boox.read();
    await pass(30_000);
    expect(boox.placeState().bar?.kind).not.toBe('elsewhere');
    expect(boox.page().unit).toBe(Math.floor(n.at(phone.player.part, phone.player.ms)!.place.unit / PAGE) * PAGE);
    expect(drive.record().deviceId).toBe('phone');
  });

  it('while the phone reads on and only the page here stopped, nothing is stored over its place', async () => {
    const { phone, boox } = await pair();
    await listen(phone);
    await pass(10_000);
    boox.voice.phone!.leave();
    await pass(120_000);
    expect(boox.local()?.deviceId).not.toBe('boox');
    expect(phone.playing()).toBe(true);
    expect(phone.asked()).toBeNull();
    expect(phone.moved()).toBeNull();
  });
});

describe('who reads here isn’t taken away', () => {
  it('pages were turned: Bard asks, and goes when it is told to', async () => {
    const { phone, boox, phoneState } = await pair();
    await boox.turn(2, 1000);
    await pass(1000);
    await listen(phone);
    await pass(3000);
    expect(phoneState()).toMatchObject({ follows: false, offers: 'asks' });
    expect(boox.page()).toEqual({ chapter: 2, unit: 1000 });
    boox.voice.phone!.leave();
    expect(phoneState().offers).toBe('quietly');
    await pass(3000);
    expect(phoneState()).toMatchObject({ follows: false, offers: 'quietly' });
    boox.voice.phone!.follow();
    await pass(1000);
    expect(phoneState()).toMatchObject({ follows: true, offers: null });
    expect(boox.page().chapter).toBe(1);
  });

  it('on the page that is spoken it goes along without a question', async () => {
    const { phone, boox, phoneState } = await pair();
    await boox.turn(1, 0);
    await pass(1000);
    await listen(phone);
    await pass(1000);
    expect(phoneState().follows).toBe(true);
  });

  it('read on after a pause, the phone goes on: asked again', async () => {
    const { phone, boox, phoneState } = await pair();
    await listen(phone);
    await pass(5000);
    await phone.controller.pausePlaying();
    await pass(1000);
    await boox.turn(1, 3500);
    await pass(1000);
    await phone.controller.togglePlay(true, true);
    await pass(2000);
    expect(phoneState()).toMatchObject({ follows: false, offers: 'asks' });
    expect(boox.page()).toEqual({ chapter: 1, unit: 3500 });
  });
});

describe('the buttons here are the phone’s', () => {
  it('Pause and Play: it goes on to the moment', async () => {
    const { phone, boox, wire } = await pair();
    await listen(phone);
    await pass(9000);
    boox.voice.pause();
    await pass(50);
    expect(phone.playing()).toBe(false);
    expect(boox.state()).toMatchObject({ playing: false, status: 'ready' });
    const ms = phone.player.ms;
    void boox.voice.play();
    await pass(50);
    expect(phone.playing()).toBe(true);
    expect(phone.player.ms - ms).toBeLessThan(1000);
    expect(boox.state()).toMatchObject({ playing: true, status: 'ready' });
    expect(wire.asked.map((a) => a.do)).toEqual(['pause', 'play']);
  });

  it('Play after a page was turned starts on that page', async () => {
    const { phone, boox } = await pair();
    await listen(phone);
    await pass(5000);
    boox.voice.pause();
    await pass(1000);
    await boox.turn(1, 2000);
    await pass(500);
    void boox.voice.play();
    await pass(100);
    expect(phone.playing()).toBe(true);
    expect(n.at(phone.player.part, phone.player.ms)!.place).toEqual({ chapter: 1, unit: 2000 });
    expect(boox.state()).toMatchObject({ playing: true, sentence: { place: { chapter: 1, unit: 2000 } } });
  });

  it('sentences forward and back, and “listen from here”', async () => {
    const { phone, boox, phoneState } = await pair();
    await listen(phone);
    await pass(5000);
    const from = boox.state().sentence!.index;
    const to = boox.voice.skip(1);
    await pass(50);
    expect((await to)?.index).toBe(from + 1);
    expect(spoken(phone)).toBe(from + 1);
    await pass(3000);
    void boox.voice.skip(-1);
    await pass(50);
    expect(spoken(phone)).toBe(from + 1); // to its start first
    void boox.voice.playFrom({ chapter: 2, unit: 1010 });
    await pass(50);
    expect(n.at(phone.player.part, phone.player.ms)!.place).toEqual({ chapter: 2, unit: 1000 });
    expect(boox.state().sentence?.place).toEqual({ chapter: 2, unit: 1000 });
    boox.voice.setSpeed(2);
    expect(phone.state().speed).toBe(1);
    expect(phoneState().follows).toBe(true);
  });

  it('a word that was on its way when the page jumped doesn’t bring it back', async () => {
    const { phone, boox, wire } = await pair();
    await listen(phone);
    await pass(5000);
    const old = wire.speech();
    wire.deaf = true;
    void boox.voice.playFrom({ chapter: 1, unit: 3000 });
    await pass(10);
    wire.say(old);
    expect(boox.state().sentence?.place).toEqual({ chapter: 1, unit: 3000 });
  });

  it('a sentence chosen while it is paused is the place, and Play starts there', async () => {
    const { phone, boox } = await pair();
    await listen(phone);
    await pass(5000);
    boox.voice.pause();
    await pass(1000);
    const from = boox.state().sentence!.index;
    void boox.voice.skip(1);
    await pass(50);
    expect(boox.state().sentence?.index).toBe(from + 1);
    void boox.voice.play();
    await pass(50);
    expect(spoken(phone)).toBe(from + 1);
    expect(boox.state().playing).toBe(true);
  });

  it('a phone that doesn’t answer: it is said, and this device’s own voice is one button away', async () => {
    const { phone, boox, wire } = await pair();
    await listen(phone);
    await pass(5000);
    boox.voice.pause();
    await pass(1000);
    wire.deaf = true;
    void boox.voice.play();
    await pass(1000);
    expect(boox.state().status).toBe('getting');
    await pass(9000);
    expect(boox.state().status).toBe('phone');
    wire.near = false;
    await pass(1500);
    void boox.voice.play();
    await pass(50);
    expect(boox.state().status).toBe('phone');
    boox.voice.phone!.leave();
    await listen(boox, 3000);
    expect(boox.playing()).toBe(true);
    expect(boox.state()).toMatchObject({ playing: true, status: 'ready' });
    await pass(60_000);
    expect(drive.record().deviceId).toBe('boox');
  });

  it('comes back by itself when the phone is near again', async () => {
    const { phone, boox, wire, phoneState } = await pair();
    await listen(phone);
    await pass(5000);
    wire.near = false;
    await pass(1500);
    expect(phoneState()).toMatchObject({ follows: true, lost: true });
    expect(boox.state().playing).toBe(false);
    await pass(20_000);
    wire.near = true;
    await pass(1500);
    expect(phoneState()).toMatchObject({ follows: true, lost: false });
    expect(boox.state()).toMatchObject({ playing: true, sentence: { index: spoken(phone) } });
  });
});
