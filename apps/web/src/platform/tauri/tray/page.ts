/** Plan 2.3: the page of the small player at the tray. `main.ts` loads it in place of Bard. */
import { mount } from 'svelte';
import { shell } from '../bridge';
import DeskPage from './DeskPage.svelte';
import TrayPlayer from './TrayPlayer.svelte';

export function openTray(target: HTMLElement): void {
  mount(TrayPlayer, { target, props: { shell } });
}

/** Bard mode's, in its place. */
export function openDeskBard(target: HTMLElement): void {
  mount(DeskPage, { target, props: { shell } });
}
