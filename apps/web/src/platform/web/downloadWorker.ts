/**
 * Dedicated download worker (plan 1.1 Task 5, findings #21, #16).
 *
 * All OPFS writes go through `createSyncAccessHandle()`, which only exists in
 * workers: each operation opens the handle, writes at an explicit offset (or
 * truncates), flushes and closes. That makes every 8 MiB chunk durable before
 * the next is fetched, resume reads the true size, and the manifest is
 * truncated before it is rewritten (so it can't end up as two JSON objects).
 *
 * `handleOpfsRequest` is the pure operation table; tests call it directly
 * against a fake OPFS. The message loop at the bottom runs only inside a
 * worker.
 */
import { dirAt, fileAt, opfsRoot, splitPath, type OpfsDir } from './opfsPaths';

export type OpfsRequest =
  | { op: 'size'; path: string }
  | { op: 'read'; path: string }
  | { op: 'write'; path: string; data: Uint8Array; at: number }
  | { op: 'truncate'; path: string; size: number }
  | { op: 'remove'; path: string }
  | { op: 'list'; dir: string };

export type OpfsResult = number | Uint8Array | string[] | null;

function isNotFound(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'NotFoundError';
}

async function walk(dir: OpfsDir, prefix: string, out: string[]): Promise<void> {
  for await (const [name, child] of dir.entries()) {
    if (child.kind === 'directory') await walk(child, `${prefix}${name}/`, out);
    else out.push(`${prefix}${name}`);
  }
}

export async function handleOpfsRequest(root: OpfsDir, req: OpfsRequest): Promise<OpfsResult> {
  switch (req.op) {
    case 'size':
    case 'read': {
      let file;
      try {
        file = await fileAt(root, req.path, false);
      } catch (err) {
        if (isNotFound(err)) return req.op === 'size' ? 0 : new Uint8Array(0);
        throw err;
      }
      const handle = await file.createSyncAccessHandle();
      try {
        const size = handle.getSize();
        if (req.op === 'size') return size;
        const buf = new Uint8Array(size);
        handle.read(buf, { at: 0 });
        return buf;
      } finally {
        handle.close();
      }
    }
    case 'write': {
      const handle = await (await fileAt(root, req.path, true)).createSyncAccessHandle();
      try {
        const n = handle.write(req.data, { at: req.at });
        if (n !== req.data.length) throw new Error(`short write: ${n} of ${req.data.length} bytes`);
        handle.flush();
      } finally {
        handle.close();
      }
      return null;
    }
    case 'truncate': {
      const handle = await (await fileAt(root, req.path, true)).createSyncAccessHandle();
      try {
        handle.truncate(req.size);
        handle.flush();
      } finally {
        handle.close();
      }
      return null;
    }
    case 'remove': {
      const segments = splitPath(req.path);
      const name = segments.pop();
      if (!name) return null;
      try {
        const parent = await dirAt(root, segments, false);
        await parent.removeEntry(name, { recursive: true });
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
      return null;
    }
    case 'list': {
      const out: string[] = [];
      let dir: OpfsDir;
      try {
        dir = await dirAt(root, splitPath(req.dir), false);
      } catch (err) {
        if (isNotFound(err)) return out;
        throw err;
      }
      await walk(dir, '', out);
      return out;
    }
  }
}

// ------------------------------------------------------------ message loop

interface WorkerScope {
  onmessage: ((e: MessageEvent<{ id: number; req: OpfsRequest }>) => void) | null;
  postMessage(msg: unknown): void;
}

declare const WorkerGlobalScope: { new (): unknown } | undefined;

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const scope = self as unknown as WorkerScope;
  // One request at a time: sync handles are exclusive per file.
  let chain: Promise<unknown> = Promise.resolve();
  scope.onmessage = (e) => {
    const { id, req } = e.data;
    chain = chain.then(async () => {
      try {
        const value = await handleOpfsRequest(await opfsRoot(), req);
        scope.postMessage({ id, ok: true, value });
      } catch (err) {
        const { name, message } = err as Error;
        scope.postMessage({ id, ok: false, name: name ?? 'Error', message: message ?? String(err) });
      }
    });
  };
}
