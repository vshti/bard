/**
 * In-memory `FileSinkFactory` standing in for OPFS (plan 1.2 Task 0/1: one
 * copy shared by demo mode, the integration harness and the downloads tests).
 */
import type { FileSink, FileSinkFactory } from '../platform/types';

export class MemFs implements FileSinkFactory {
  readonly store = new Map<string, Uint8Array>();

  async open(path: string): Promise<FileSink> {
    return {
      size: async () => this.store.get(path)?.length ?? 0,
      read: async () => this.store.get(path) ?? new Uint8Array(0),
      write: async (data: Uint8Array, at: number) => {
        const cur = this.store.get(path) ?? new Uint8Array(0);
        const next = new Uint8Array(Math.max(cur.length, at + data.length));
        next.set(cur);
        next.set(data, at);
        this.store.set(path, next);
      },
      truncate: async (size: number) => {
        const cur = this.store.get(path) ?? new Uint8Array(0);
        const next = new Uint8Array(size);
        next.set(cur.subarray(0, Math.min(size, cur.length)));
        this.store.set(path, next);
      },
      delete: async () => {
        this.store.delete(path);
      },
    };
  }

  async remove(path: string): Promise<void> {
    for (const key of [...this.store.keys()]) {
      if (key === path || key.startsWith(`${path}/`)) this.store.delete(key);
    }
  }

  async list(dir: string): Promise<string[]> {
    const prefix = dir ? `${dir.replace(/\/+$/, '')}/` : '';
    return [...this.store.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  }

  /** Raw contents for assertions. */
  contents(path: string): Uint8Array | undefined {
    return this.store.get(path);
  }
}
