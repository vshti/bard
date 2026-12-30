/** Bard mode's page in place of `page.ts`. On its own: the other one's styles would give this window a background. */
import { mount } from 'svelte';
import { shell } from '../bridge';
import DeskPage from './DeskPage.svelte';

export function openDeskBard(target: HTMLElement): void {
  mount(DeskPage, { target, props: { shell } });
}
