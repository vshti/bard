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
}
