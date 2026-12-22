/**
 * Dev-only spike page (plan Task 6 step 5 / spec §11.4): runs `probe` on a
 * real Drive file through `driveRangeReader` and prints chapters, duration
 * and bytes read. Not part of the app UI and not linked anywhere.
 *
 * The access token comes from a form field and is used only as an
 * Authorization header by DriveClient — never in a URL (global constraint).
 */
import { DriveClient, type TokenProvider } from '../src/core/drive/driveClient';
import { driveRangeReader } from '../src/core/media/rangeReader';
import { probe } from '../src/core/media/probe';
import { audioExt } from '../src/core/types';

/** Counts every byte the probe actually reads from Drive. */
class CountingDrive extends DriveClient {
  bytesRead = 0;

  constructor(token: string) {
    const tokens: TokenProvider = { getToken: async () => token };
    super(tokens);
  }

  override async readRange(id: string, offset: number, length: number): Promise<Uint8Array> {
    const data = await super.readRange(id, offset, length);
    this.bytesRead += data.length;
    return data;
  }
}

const form = document.getElementById('form') as HTMLFormElement;
const tokenInput = document.getElementById('token') as HTMLInputElement;
const fileIdInput = document.getElementById('file-id') as HTMLInputElement;
const output = document.getElementById('output') as HTMLPreElement;

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  output.textContent = 'Probing…';
  try {
    const drive = new CountingDrive(tokenInput.value);
    const fileId = fileIdInput.value.trim();
    const node = await drive.getFile(fileId);
    const ext = audioExt(node.name);
    if (!ext) {
      output.textContent = `"${node.name}" is not an audio file by extension.`;
      return;
    }
    const reader = driveRangeReader(drive, { id: node.id, size: Number(node.size ?? '0') });
    const result = await probe(reader, ext);
    output.textContent = JSON.stringify(
      {
        file: node.name,
        sizeBytes: node.size,
        bytesRead: drive.bytesRead,
        ...result,
      },
      (_key, value) => (value instanceof Uint8Array ? `[${value.length} bytes]` : value),
      2,
    );
  } catch (error) {
    output.textContent = `Probe failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});