/**
 * IndexedDB-backed KeyValueStore (plan Task 5): database `KV_DB_NAME`, store
 * `kv`. One object store, keys are plain strings.
 */
import { openDB, type IDBPDatabase } from 'idb';
import type { KeyValueStore } from '../../platform/types';

import { KV_DB_NAME } from './storageKeys';
const DB_NAME = KV_DB_NAME;
const DB_VERSION = 1;
const STORE = 'kv';

export class IdbStore implements KeyValueStore {
  private dbPromise: Promise<IDBPDatabase> | null = null;

  private db(): Promise<IDBPDatabase> {
    this.dbPromise ??= openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      },
    });
    return this.dbPromise;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const db = await this.db();
    return (await db.get(STORE, key)) as T | undefined;
  }

  async set<T>(key: string, v: T): Promise<void> {
    const db = await this.db();
    await db.put(STORE, v, key);
  }

  async del(key: string): Promise<void> {
    const db = await this.db();
    await db.delete(STORE, key);
  }

  async keys(prefix: string): Promise<string[]> {
    const db = await this.db();
    const all = await db.getAllKeys(STORE);
    return all.filter((k): k is string => typeof k === 'string' && k.startsWith(prefix));
  }
}