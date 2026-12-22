<script lang="ts">
  /**
   * Plan 1.2 Task 14 (m10): a new version took over this page. Non-blocking:
   * it never reloads by itself (so playback is never cut off); the listener
   * reloads when they choose to.
   */
  import { updateReady } from '../../app/serviceWorker';
  import Icon from '../icons/Icon.svelte';
</script>

{#if $updateReady}
  <div class="update-toast" role="status">
    <span>Update ready</span>
    <button onclick={() => location.reload()}>Reload</button>
    <button class="update-dismiss" aria-label="Dismiss" onclick={() => updateReady.set(false)}><Icon name="close" size={16} /></button>
  </div>
{/if}
