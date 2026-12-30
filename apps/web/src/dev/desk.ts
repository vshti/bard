/** Demo only: puts `DeskPreview.svelte` over the app, until its bard opens Bard. */
import { mount, unmount } from 'svelte';
import DeskPreview from './DeskPreview.svelte';

let open = false;
export function openDesk(): void {
  if (open) return;
  open = true;
  const target = document.body.appendChild(document.createElement('div'));
  const desk = mount(DeskPreview, {
    target,
    props: {
      onLeave: () => {
        open = false;
        void unmount(desk);
        target.remove();
      },
    },
  });
}
