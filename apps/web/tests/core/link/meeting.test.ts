/** Devices find each other by their cards in Drive, whoever comes first, and lose each other in the ways they do. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardName, parseCard } from '../../../src/core/link/card';
import { createMeeting } from '../../../src/core/link/meeting';
import { Box, Net } from './fakes';

function device(box: Box, net: Net, id: string, restMs = 30_000) {
  const open = new Map<string, (text: string) => boolean>();
  const heard: string[] = [];
  let seen = 0;
  const meeting = createMeeting({
    box,
    me: { id, name: () => `The ${id}` },
    makePeer: net.make,
    restMs: () => restMs,
    onOpen: (other, name, send) => void (open.set(other, send), heard.push(`+${name}`)),
    onText: (other, text) => void heard.push(`${other}: ${text}`),
    onClosed: (other) => void (open.delete(other), heard.push(`-${other}`)),
    onSeen: (n) => (seen = n),
  });
  return { meeting, open, heard, seen: () => seen };
}

describe('meeting by cards', () => {
  beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2027, 0, 1) }));
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('the one who comes last calls, and both can talk', async () => {
    const [box, net] = [new Box(), new Net()];
    const [pc, pad] = [device(box, net, 'pc', 5_000), device(box, net, 'pad', 5_000)];
    pc.meeting.start();
    await pass(20_000);
    expect(net.offers).toBe(0);
    pad.meeting.start();
    await pass(10_000);
    expect([...pc.open.keys(), ...pad.open.keys()]).toEqual(['pad', 'pc']);
    expect(net.offers).toBe(1);
    expect(pad.heard).toEqual(['+The pc']);
    pad.open.get('pc')!('hello');
    await pass(0);
    expect(pc.heard).toEqual(['+The pad', 'pad: hello']);
    expect(pc.seen()).toBe(1);
  });

  it('two that start at the same moment get one line', async () => {
    const [box, net] = [new Box(), new Net()];
    const [a, b] = [device(box, net, 'a'), device(box, net, 'b')];
    a.meeting.start();
    b.meeting.start();
    await pass(60_000);
    expect(a.open.size).toBe(1);
    expect(b.open.size).toBe(1);
    expect(a.heard).toEqual(['+The b']);
    expect(b.heard).toEqual(['+The a']);
  });

  it('three all get to each other', async () => {
    const [box, net] = [new Box(), new Net()];
    const all = ['a', 'b', 'c'].map((id) => device(box, net, id, 5_000));
    for (const d of all) {
      d.meeting.start();
      await pass(3_000);
    }
    await pass(60_000);
    expect(all.map((d) => d.open.size)).toEqual([2, 2, 2]);
  });

  it('connected, Drive is hardly written to', async () => {
    const [box, net] = [new Box(), new Net()];
    device(box, net, 'a').meeting.start();
    device(box, net, 'b').meeting.start();
    await pass(60_000);
    const { writes } = box;
    await pass(60 * 60_000);
    expect(box.writes - writes).toBeLessThanOrEqual(2 * 16);
  });

  it('one that leaves and comes back is found again', async () => {
    const [box, net] = [new Box(), new Net()];
    const [a, b] = [device(box, net, 'a', 5_000), device(box, net, 'b', 5_000)];
    a.meeting.start();
    b.meeting.start();
    await pass(30_000);
    void b.meeting.stop();
    await pass(10_000);
    expect(a.open.size).toBe(0);
    expect(parseCard(box.files.get(cardName('b'))!.text)!.gone).toBe(true);
    await pass(60_000);
    expect(a.seen()).toBe(0);
    b.meeting.start();
    await pass(20_000);
    expect(a.open.size).toBe(1);
    expect(b.open.size).toBe(1);
  });

  it('a line that only one side has lost is made anew', async () => {
    const [box, net] = [new Box(), new Net()];
    const [a, b] = [device(box, net, 'a', 5_000), device(box, net, 'b', 5_000)];
    a.meeting.start();
    b.meeting.start();
    await pass(30_000);
    b.meeting.drop('a');
    await pass(30_000);
    expect(a.open.size).toBe(1);
    expect(b.open.size).toBe(1);
    expect(a.heard.at(-1)).toBe('+The b');
  });

  it('not in the same network, it tries less and less, and at once when asked', async () => {
    const [box, net] = [new Box(), new Net()];
    net.canMeet = false;
    const [a, b] = [device(box, net, 'a'), device(box, net, 'b')];
    a.meeting.start();
    b.meeting.start();
    await pass(30 * 60_000);
    expect(net.offers).toBeLessThan(16);
    net.canMeet = true;
    a.meeting.hurry();
    b.meeting.hurry();
    await pass(40_000);
    expect(a.open.size).toBe(1);
  });

  it('without Drive it goes on later, and a device that only vanished counts no more', async () => {
    const [box, net] = [new Box(), new Net()];
    const a = device(box, net, 'a', 5_000);
    box.files.set(cardName('old'), { text: JSON.stringify({ v: 1, name: 'Old', run: 'r', calls: {}, answers: {} }), version: new Date(Date.now() + 3_600_000 - 20 * 60_000).toISOString() });
    box.files.set(cardName('ancient'), { text: '{}', version: new Date(Date.now() - 40 * 86_400_000).toISOString() });
    box.isDown = true;
    a.meeting.start();
    await pass(30_000);
    box.isDown = false;
    await pass(10_000);
    expect(a.seen()).toBe(0);
    expect(net.offers).toBe(0);
    expect([...box.files.keys()]).toEqual([cardName('old'), cardName('a')]);
  });
});

describe('a card', () => {
  it('of another kind is none', () => {
    for (const text of ['', '[]', '{"v":2,"name":"a","run":"b"}', '{"v":1,"name":"a"}']) expect(parseCard(text)).toBeNull();
    expect(parseCard('{"v":1,"name":"a","run":"b","calls":{"x":{"id":1,"sdp":""},"y":{"id":"i","sdp":"s"}}}')!.calls).toEqual({ y: { id: 'i', sdp: 's' } });
  });
});
