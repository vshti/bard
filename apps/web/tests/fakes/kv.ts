import type { KeyValueStore } from '../../src/platform/types';

/** A store in memory. Values are copied, as IndexedDB does. */
export class Kv implements KeyValueStore {
  readonly map = new Map<string, unknown>();
  /** How many bytes of files it takes; past that a write fails, as on a full device. */
  room = Infinity;

  async get<T>(key: string): Promise<T | undefined> {
    return structuredClone(this.map.get(key)) as T | undefined;
  }
  async set<T>(key: string, v: T): Promise<void> {
    const size = v instanceof Uint8Array ? v.length : 0;
    if (size > this.room) throw new DOMException('full', 'QuotaExceededError');
    this.room -= size;
    this.map.set(key, structuredClone(v));
  }
  async del(key: string): Promise<void> {
    this.map.delete(key);
  }
  async keys(prefix: string): Promise<string[]> {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}
