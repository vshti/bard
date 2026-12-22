import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { IdbStore } from '../../../src/platform/web/storage';

test('IdbStore round-trips values and deletes them', async () => {
  const store = new IdbStore();
  await store.set('progress/book1', { positionMs: 123, partId: 'p1' });
  expect(await store.get('progress/book1')).toEqual({ positionMs: 123, partId: 'p1' });
  await store.del('progress/book1');
  expect(await store.get('progress/book1')).toBeUndefined();
});

test('keys returns stored keys with the given prefix', async () => {
  const store = new IdbStore();
  await store.set('progress/a', 1);
  await store.set('progress/b', 2);
  await store.set('settings', 3);
  const keys = await store.keys('progress/');
  expect(keys.sort()).toEqual(['progress/a', 'progress/b']);
});