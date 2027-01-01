/**
 * Brings this device together with the listener's other ones, by the cards in Drive (`card.ts`). Whoever comes last calls
 * those that are there. When two call each other at once, the one with the smaller id goes on and the other answers.
 * Once two are connected Drive is needed no more, and is only looked at now and then for a third one.
 */
import { cardName, deviceOf, parseCard, type Card } from './card';

/** The direct line to one device. A new one for each try. */
export interface Peer {
  offer(): Promise<string>;
  answer(offer: string): Promise<string>;
  accept(answer: string): Promise<void>;
  /** False when it isn't open. */
  send(text: string): boolean;
  close(): void;
}
export interface PeerEvents {
  onOpen(): void;
  onText(text: string): void;
  /** Once, also when it never was open. Not after `close`. */
  onClosed(): void;
}
export type MakePeer = (on: PeerEvents) => Peer;

/** `version` is the time of Drive's own clock, so that those of the devices don't matter. */
export interface CardBox {
  list(): Promise<Array<{ name: string; version: string }>>;
  get(name: string): Promise<{ text: string; version: string } | null>;
  put(name: string, text: string): Promise<{ version: string }>;
  del(name: string): Promise<void>;
}

export interface MeetingDeps {
  box: CardBox;
  me: { id: string; name(): string };
  makePeer: MakePeer;
  /** How long until Drive is looked at again, when nobody is being called. */
  restMs(): number;
  onOpen(deviceId: string, name: string, send: (text: string) => boolean): void;
  onText(deviceId: string, text: string): void;
  onClosed(deviceId: string): void;
  /** How many devices have Bard open now, this one left out. */
  onSeen?(count: number): void;
  newId?: () => string;
  now?: () => number;
}

/** A card is written again so often while Bard is open, and counts for a little longer. */
const AGAIN_MS = 4 * 60_000;
const FRESH_MS = 9 * 60_000;
/** An offer, or an answer, is of use for so long. */
const NOTE_MS = 90_000;
/** While somebody is called, or has just been answered. */
const QUICK_MS = 2_000;
/** After this long without a connection the call has failed. */
const CALL_MS = 60_000;
/** So long after a failed call comes the next, and the last again and again. */
const WAITS_MS = [10_000, 60_000, 5 * 60_000];
/** Cards of devices that are long gone. */
const OLD_MS = 30 * 24 * 60 * 60_000;

interface Line {
  peer: Peer;
  /** Of the call it came from. */
  id: string;
  ours: boolean;
  state: 'calling' | 'open';
  since: number;
  run: string;
}

export function createMeeting(deps: MeetingDeps): { start(): void; stop(): Promise<void>; hurry(): void; drop(deviceId: string): void } {
  const { box, me, makePeer } = deps;
  const now = deps.now ?? (() => Date.now());
  const newId = deps.newId ?? (() => crypto.randomUUID());

  let isOn = false;
  /** Counts the starts and stops: what an earlier one is still waiting for is no longer wanted. */
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run = newId();
  const lines = new Map<string, Line>();
  const cards = new Map<string, { version: string; card: Card | null }>();
  /** Calls that were taken, or let go. */
  const done = new Set<string>();
  const fails = new Map<string, { run: string; times: number; until: number }>();
  let calls: Record<string, { id: string; sdp: string; at: number }> = {};
  let answers: typeof calls = {};
  let written = '';
  let writtenAt = -Infinity;
  /** What Drive's clock is ahead of this one. */
  let ahead: number | null = null;

  const names = new Map<string, string>();

  function open(deviceId: string, run: string, id: string, ours: boolean): Line {
    const line: Line = {
      peer: makePeer({
        onOpen() {
          if (lines.get(deviceId) !== line) return;
          line.state = 'open';
          fails.delete(deviceId);
          delete calls[deviceId];
          delete answers[deviceId];
          deps.onOpen(deviceId, names.get(deviceId) ?? '', (text) => line.peer.send(text));
        },
        onText: (text) => void (lines.get(deviceId) === line && deps.onText(deviceId, text)),
        onClosed: () => void (lines.get(deviceId) === line && end(deviceId)),
      }),
      id,
      ours,
      state: 'calling',
      since: now(),
      run,
    };
    lines.set(deviceId, line);
    return line;
  }

  function end(deviceId: string): void {
    const line = lines.get(deviceId);
    if (!line) return;
    lines.delete(deviceId);
    line.peer.close();
    done.add(line.id);
    delete calls[deviceId];
    delete answers[deviceId];
    if (line.state === 'open') {
      deps.onClosed(deviceId);
      // It may only have gone round the corner, or off for good: its card tells.
      fails.set(deviceId, { run: line.run, times: 0, until: now() + QUICK_MS });
    } else {
      const before = fails.get(deviceId);
      const times = before?.run === line.run ? before.times + 1 : 1;
      fails.set(deviceId, { run: line.run, times, until: now() + WAITS_MS[Math.min(times, WAITS_MS.length) - 1]! });
    }
    if (isOn) plan(0);
  }

  async function write(gone = false): Promise<void> {
    const noteOf = (all: typeof calls): Card['calls'] => Object.fromEntries(Object.entries(all).filter(([, n]) => now() - n.at < NOTE_MS).map(([to, { id, sdp }]) => [to, { id, sdp }]));
    const card: Card = { v: 1, name: me.name(), run, ...(gone ? { gone: true as const } : {}), calls: gone ? {} : noteOf(calls), answers: gone ? {} : noteOf(answers) };
    const text = JSON.stringify(card);
    if (text === written && now() - writtenAt < AGAIN_MS) return;
    const { version } = await box.put(cardName(me.id), text);
    written = text;
    writtenAt = now();
    ahead = Date.parse(version) - writtenAt;
  }

  async function look(mine: number): Promise<void> {
    await write(); // first: the one who is found has to find this one too, and it tells Drive's time
    if (mine !== turn) return;
    const list = await box.list();
    if (mine !== turn) return;
    const driveNow = now() + (ahead ?? 0);
    let seen = 0;
    for (const { name, version } of list) {
      const id = deviceOf(name);
      if (!id || id === me.id) continue;
      const age = driveNow - Date.parse(version);
      if (age > OLD_MS) void box.del(name).catch(() => {});
      if (age > FRESH_MS) continue;
      if (cards.get(id)?.version !== version) {
        const file = await box.get(name);
        if (mine !== turn) return;
        cards.set(id, { version, card: file && parseCard(file.text) });
      }
      const card = cards.get(id)?.card;
      if (!card || card.gone) continue;
      seen++;
      names.set(id, card.name);
      await meet(id, card, age, mine);
      if (mine !== turn) return;
    }
    deps.onSeen?.(seen);
    for (const [id, line] of [...lines]) if (line.state === 'calling' && now() - line.since > CALL_MS) end(id);
    await write();
  }

  async function meet(id: string, card: Card, age: number, mine: number): Promise<void> {
    const line = lines.get(id);
    const call = card.calls[me.id];
    const isNew = !!call && !done.has(call.id) && line?.id !== call.id && age < NOTE_MS;
    if (isNew) {
      // Both called at once: one call is enough. An open line that the other side has given up is none.
      if (line?.state === 'calling' && line.ours && me.id < id) return;
      if (line) {
        lines.delete(id);
        line.peer.close();
        done.add(line.id);
        delete calls[id];
        if (line.state === 'open') deps.onClosed(id);
      }
      const answering = open(id, card.run, call.id, false);
      try {
        const sdp = await answering.peer.answer(call.sdp);
        if (mine === turn && lines.get(id) === answering) answers[id] = { id: call.id, sdp, at: now() };
      } catch {
        if (lines.get(id) === answering) end(id);
      }
      return;
    }
    if (line) {
      const answer = card.answers[me.id];
      if (line.state === 'calling' && line.ours && answer?.id === line.id && !done.has(answer.id)) {
        done.add(answer.id);
        await line.peer.accept(answer.sdp).catch(() => lines.get(id) === line && end(id));
      }
      return;
    }
    const failed = fails.get(id);
    if (failed && failed.run === card.run && now() < failed.until) return;
    const calling = open(id, card.run, newId(), true);
    try {
      const sdp = await calling.peer.offer();
      if (mine === turn && lines.get(id) === calling) calls[id] = { id: calling.id, sdp, at: now() };
    } catch {
      if (lines.get(id) === calling) end(id);
    }
  }

  let isLooking = false;
  let again = false;
  async function round(): Promise<void> {
    if (isLooking) return void (again = true);
    isLooking = true;
    const mine = turn;
    try {
      await look(mine);
    } catch {
      // Offline, or not signed in: the next look tries again.
    }
    isLooking = false;
    if (!isOn) return;
    const isCalling = [...lines.values()].some((l) => l.state === 'calling');
    plan(again || mine !== turn ? 0 : isCalling ? QUICK_MS : deps.restMs());
    again = false;
  }
  function plan(ms: number): void {
    clearTimeout(timer);
    timer = setTimeout(() => void round(), ms);
  }

  return {
    start() {
      if (isOn) return;
      isOn = true;
      turn++;
      run = newId();
      fails.clear();
      plan(0);
    },
    async stop() {
      if (!isOn) return;
      isOn = false;
      turn++;
      clearTimeout(timer);
      for (const id of [...lines.keys()]) end(id);
      calls = {};
      answers = {};
      await write(true).catch(() => {});
    },
    /** Somebody may have just come: looks now. */
    hurry() {
      if (!isOn) return;
      for (const f of fails.values()) f.until = 0;
      plan(0);
    },
    drop: (deviceId) => end(deviceId),
  };
}
