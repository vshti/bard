import { expect, test } from 'vitest';
import { READ, READING, type BookState } from '../../src/app/hardcover';
import { syncSign } from '../../src/ui/hardcoverText';

const state = (more: Partial<BookState> = {}): BookState => ({ match: { id: 1, title: 'A', edition: null }, shelf: { status: READING }, there: READING, waits: false, sending: true, sent: null, details: null, ...more });

test('the sign says "on" only when what is read goes to Hardcover', () => {
  expect(syncSign(state({ match: null }), true)).toBeNull();
  expect(syncSign(state(), true)?.kind).toBe('on');
  expect(syncSign(state(), true, 'offline')?.kind).toBe('on'); // it goes later
  expect(syncSign(state({ shelf: { status: READ }, there: READ }), true)?.kind).toBe('on');
  expect(syncSign(state({ there: null, waits: true }), true)?.kind).toBe('on');
  expect(syncSign(state(), false)).toEqual({ kind: 'off', text: 'Hardcover is disconnected' });
  expect(syncSign(state({ sending: false }), true)).toEqual({ kind: 'off', text: 'Hardcover syncing is off' });
  expect(syncSign(state({ there: null }), true)?.text).toContain('not marked as Reading');
  expect(syncSign(state(), true, 'refused')?.kind).toBe('off');
});
