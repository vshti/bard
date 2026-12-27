/**
 * driveRangeReader (plan Task 6): block fetches through DriveClient.readRange,
 * a 64-entry LRU of blocks, and truncation at EOF.
 */
import { expect, test } from 'vitest';
import { DriveClient, RangeNotHonouredError, type TokenProvider } from '../../../src/core/drive/driveClient';
import { driveRangeReader } from '../../../src/core/media/rangeReader';

/** Serves bytes from an in-memory file and records every readRange call. */
class FakeDrive extends DriveClient {
  calls: Array<{ offset: number; length: number }> = [];

  constructor(private readonly data: Uint8Array) {
    super({ getToken: async () => 'token' } satisfies TokenProvider);
  }

  override async readRange(_id: string, offset: number, length: number): Promise<Uint8Array> {
    this.calls.push({ offset, length });
    if (offset >= this.data.length) return new Uint8Array(0);
    const end = Math.min(offset + length, this.data.length);
    return this.data.slice(offset, end);
  }
}

function makeData(size: number): Uint8Array {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = i % 251;
  return data;
}

test('reads span whole blocks and return the exact requested bytes', async () => {
  const data = makeData(1000);
  const drive = new FakeDrive(data);
  const reader = driveRangeReader(drive, { id: 'file1', size: data.length }, 256);

  const bytes = await reader.read(200, 100);

  expect(bytes).toEqual(data.slice(200, 300));
  // 200..299 spans block 0 (0-255) and block 1 (256-511); each is one fetch.
  expect(drive.calls).toEqual([
    { offset: 0, length: 256 },
    { offset: 256, length: 256 },
  ]);
});

test('repeated reads of a cached block do not hit Drive again', async () => {
  const data = makeData(1000);
  const drive = new FakeDrive(data);
  const reader = driveRangeReader(drive, { id: 'file1', size: data.length }, 256);

  await reader.read(0, 10);
  await reader.read(5, 10);

  expect(drive.calls).toEqual([{ offset: 0, length: 256 }]);
});

test('evicts the least recently used block once more than 64 are cached', async () => {
  const data = makeData(70 * 1024);
  const drive = new FakeDrive(data);
  const reader = driveRangeReader(drive, { id: 'big', size: data.length }, 1024);

  // Cache blocks 0..64 in order; the 65th insert evicts block 0.
  for (let i = 0; i <= 64; i++) await reader.read(i * 1024, 1);
  const callsAfterWarm = drive.calls.length;

  await reader.read(0, 1); // block 0 was evicted → refetched
  expect(drive.calls.length).toBe(callsAfterWarm + 1);

  await reader.read(64 * 1024, 1); // block 64 is still cached
  expect(drive.calls.length).toBe(callsAfterWarm + 1);
});

test('reads at or past EOF return only the available bytes', async () => {
  const data = makeData(1000);
  const drive = new FakeDrive(data);
  const reader = driveRangeReader(drive, { id: 'file1', size: data.length }, 256);

  const partial = await reader.read(900, 500);
  expect(partial).toEqual(data.slice(900, 1000));

  const past = await reader.read(2000, 10);
  expect(past).toEqual(new Uint8Array(0));
});

test('a file shorter than its stated size ends in an error, not in a read without end', async () => {
  const drive = new FakeDrive(makeData(1000));
  const reader = driveRangeReader(drive, { id: 'file1', size: 1200 }, 256);
  await expect(reader.read(900, 200)).rejects.toThrow(RangeNotHonouredError);
  await expect(reader.read(1100, 50)).rejects.toThrow(RangeNotHonouredError);
});
