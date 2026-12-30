<script lang="ts">
  // Plan 1.6 Task 4: the Edit book sheet, once at the app root, so that it
  // opens the same way from the library and the player and outlives both.
  import { editingBookId } from '../../stores/app';
  import { returnFocus } from '../../returnFocus';
  import EditBookSheet from './EditBookSheet.svelte';

  function close(): void {
    editingBookId.set(null);
    void returnFocus();
  }
</script>

{#if $editingBookId !== null}
  <EditBookSheet bookId={$editingBookId} onClose={close} />
{/if}
