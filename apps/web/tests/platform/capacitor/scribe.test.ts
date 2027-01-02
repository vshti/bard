/** The phone writes down an audiobook: what native tells bit by bit ends as one promise. */
import { expect, it, vi } from 'vitest';
import { nativeScribe } from '../../../src/platform/capacitor/scribe';
import { failing, fakePlugin } from './link';

const TASK = { bookId: 'b', fileId: 'f', size: 7, ext: 'm4b', title: 'A Book', fromMs: 5, names: [], ear: 'parakeet' as const };

it('tells every piece, and ends with the file', async () => {
  const { plugin } = fakePlugin();
  const heard = vi.fn();
  const piece = { toMs: 9, words: [[6, 'Word', 100]] as Array<[number, string, number]> };
  plugin.writeDown.mockImplementation(async (_, cb) => (cb(null), cb(piece), setTimeout(() => cb({ over: true, why: null })), '1'));
  await nativeScribe(plugin).writeDown(TASK, heard);
  expect(plugin.writeDown.mock.calls[0]![0]).toEqual({ bookId: 'b', fileId: 'f', size: 7, title: 'A Book', fromMs: 5 });
  expect(heard.mock.calls).toEqual([[piece]]);
});

it('says why it ended before', async () => {
  const { plugin } = fakePlugin();
  const came = vi.fn();
  plugin.loadModel.mockImplementation(async (_, cb) => (cb({ part: 0.5 }), cb({ over: true, why: 'wifi' }), '1'));
  await expect(nativeScribe(plugin).loadModel('parakeet', came)).rejects.toBe('wifi');
  expect(came.mock.calls).toEqual([[0.5]]);
  plugin.writeDown.mockImplementation(failing('bad-call'));
  await expect(nativeScribe(plugin).writeDown(TASK, () => {})).rejects.toBe('failed');
});
