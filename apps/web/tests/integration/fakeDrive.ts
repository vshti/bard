/**
 * Test-side FakeDrive (plan 1.2 Task 1): the implementation lives in
 * `src/dev/fakeDrive.ts` (shared with demo mode); this wrapper seeds the
 * owner-library fixture by default, as the integration tests expect.
 */
import { FakeDrive as BaseFakeDrive } from '../../src/dev/fakeDrive';
import { audioFixtureBytes, ownerLibrary } from '../fixtures/library-tree';

export { MY_DRIVE_ID, REQUIRED_SCOPES, type FakeFile } from '../../src/dev/fakeDrive';

export class FakeDrive extends BaseFakeDrive {
  constructor(seedOwnerLibrary = true) {
    super(seedOwnerLibrary ? { tree: ownerLibrary, bytes: audioFixtureBytes } : undefined);
  }

  /** As the native part writes it: the file may be new. */
  putAppData(name: string, text: string): void {
    if (this.appData(name)) return this.writeAppData(name, text);
    const id = `f-app-new-${this.made++}`;
    const file = { id, name, mimeType: 'application/octet-stream', size: '0', modifiedTime: '', parents: ['appDataFolder'], trashed: false };
    this['files'].set(id, file);
    this.writeAppData(name, text);
  }
  private made = 0;

  /** All that Bard keeps in its hidden folder goes, as with "Delete hidden app data" in Drive's settings. */
  removeAllAppData(): void {
    for (const [id, f] of [...this['files']]) if (f.parents.includes('appDataFolder')) this['files'].delete(id);
  }

  /** Another device deletes it. */
  removeAppData(name: string): void {
    this['files'].delete(this.appDataId(name)!);
  }
}
