/** Plan 2.3: the page of the small player at the tray. `main.ts` loads it in place of Bard. */
import { mount } from 'svelte';
import { shell } from '../bridge';
import TrayPlayer from './TrayPlayer.svelte';

export function openTray(target: HTMLElement): void {
  mount(TrayPlayer, { target, props: { shell } });
}
