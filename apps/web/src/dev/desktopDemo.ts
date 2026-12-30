/**
 * Plan 2.1: the screens of the demo Windows app (mode `windows-demo`), with Drive and Google's sign-in played by
 * `pnpm -C apps/web fake-drive` on the same PC. Only reachable from `startApp()` behind that mode.
 */
import { startAppWith } from '../app/compose';
import type { AppContext } from '../ui/stores/app';
import { toFakeDrive } from './androidDemo';
import { FakeGemini } from './fakeGemini';

export async function startDesktopDemo(): Promise<AppContext> {
  const { desktopPlatform } = await import('../platform/tauri/platform');
  return startAppWith({ platform: desktopPlatform(), deps: { fetchFn: toFakeDrive('http://127.0.0.1:5190'), geminiFetch: new FakeGemini().fetch } });
}
