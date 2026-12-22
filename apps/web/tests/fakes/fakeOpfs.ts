/**
 * In-memory OPFS stand-in (plan 1.1 Task 5): directory and file handles with
 * the behaviours the real thing enforces and the old MemFs fakes hid —
 *   - `removeEntry` of a non-empty directory throws unless `{ recursive: true }`;
 *   - a missing entry throws `NotFoundError`;
 *   - a file allows one sync access handle at a time;
 *   - sync handles write at an explicit offset and can truncate.
 */

function domError(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

export interface FakeSyncHandle {
  getSize(): number;
  read(buf: Uint8Array, opts?: { at?: number }): number;
  write(buf: Uint8Array, opts?: { at?: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

export class FakeFile {
  readonly kind = 'file' as const;
  bytes = new Uint8Array(0);
  private locked = false;

  constructor(readonly name: string) {}

  async getFile(): Promise<Blob> {
    return new Blob([this.bytes.slice()]);
  }

  async createSyncAccessHandle(): Promise<FakeSyncHandle> {
    if (this.locked) throw domError('NoModificationAllowedError', `${this.name} is locked`);
    this.locked = true;
    let open = true;
    const check = (): void => {
      if (!open) throw domError('InvalidStateError', 'handle closed');
    };
    const resize = (size: number): void => {
      const next = new Uint8Array(size);
      next.set(this.bytes.subarray(0, Math.min(size, this.bytes.length)));
      this.bytes = next;
    };
    return {
      getSize: () => {
        check();
        return this.bytes.length;
      },
      read: (buf, opts = {}) => {
        check();
        const at = opts.at ?? 0;
        const chunk = this.bytes.subarray(at, at + buf.length);
        buf.set(chunk);
        return chunk.length;
      },
      write: (buf, opts = {}) => {
        check();
        const at = opts.at ?? 0;
        if (at + buf.length > this.bytes.length) resize(at + buf.length);
        this.bytes.set(buf, at);
        return buf.length;
      },
      truncate: (size) => {
        check();
        resize(size);
      },
      flush: () => check(),
      close: () => {
        open = false;
        this.locked = false;
      },
    };
  }
}

export class FakeDir {
  readonly kind = 'directory' as const;
  readonly children = new Map<string, FakeDir | FakeFile>();

  constructor(readonly name = '') {}

  async getDirectoryHandle(name: string, opts: { create?: boolean } = {}): Promise<FakeDir> {
    const found = this.children.get(name);
    if (found instanceof FakeDir) return found;
    if (found) throw domError('TypeMismatchError', `${name} is a file`);
    if (!opts.create) throw domError('NotFoundError', `no directory ${name}`);
    const dir = new FakeDir(name);
    this.children.set(name, dir);
    return dir;
  }

  async getFileHandle(name: string, opts: { create?: boolean } = {}): Promise<FakeFile> {
    const found = this.children.get(name);
    if (found instanceof FakeFile) return found;
    if (found) throw domError('TypeMismatchError', `${name} is a directory`);
    if (!opts.create) throw domError('NotFoundError', `no file ${name}`);
    const file = new FakeFile(name);
    this.children.set(name, file);
    return file;
  }

  async removeEntry(name: string, opts: { recursive?: boolean } = {}): Promise<void> {
    const found = this.children.get(name);
    if (!found) throw domError('NotFoundError', `no entry ${name}`);
    if (found instanceof FakeDir && found.children.size > 0 && !opts.recursive) {
      throw domError('InvalidModificationError', `${name} is not empty`);
    }
    this.children.delete(name);
  }

  async *entries(): AsyncIterableIterator<[string, FakeDir | FakeFile]> {
    for (const entry of [...this.children.entries()]) yield entry;
  }

  /** Test helper: the entry at a slash path, or undefined. */
  at(path: string): FakeDir | FakeFile | undefined {
    let node: FakeDir | FakeFile | undefined = this;
    for (const seg of path.split('/').filter(Boolean)) {
      if (!(node instanceof FakeDir)) return undefined;
      node = node.children.get(seg);
    }
    return node;
  }
}
