<script lang="ts">
  // Plan 1.6 Task 4: the Edit book sheet, once at the app root, so that it
  // opens the same way from the library and the player and outlives both.
  import { tick } from 'svelte';
  import { editingBookId } from '../../stores/app';
  import EditBookSheet from './EditBookSheet.svelte';

  /**
   * The sheet gives focus back to the tile or button that had it. A tile may
   * be gone by then (the book moved into a series): then the page gets it,
   * so that Tab goes on from there and not from the top of the window.
   */
  async function close(): Promise<void> {
    editingBookId.set(null);
    await tick();
    if (document.activeElement && document.activeElement !== document.body) return;
    const player = document.querySelector<HTMLElement>('.player');
    if (player) {
      player.focus({ preventScroll: true });
      return;
    }
    const page = document.querySelector<HTMLElement>('.content');
    if (!page) return;
    page.tabIndex = -1;
    page.addEventListener('blur', () => page.removeAttribute('tabindex'), { once: true });
    page.focus({ preventScroll: true });
  }
</script>

{#if $editingBookId !== null}
  <EditBookSheet bookId={$editingBookId} onClose={() => void close()} />
{/if}
