<script lang="ts">
  /** Plan 5: the reader's account at hardcover.app. */
  import type { Hardcover } from '../../app/hardcover';
  import Connect from '../components/hardcover/Connect.svelte';

  let { hardcover }: { hardcover: Hardcover } = $props();
  const { account, signedOut } = $derived(hardcover);
</script>

<section class="set-part">
  <h3>Hardcover</h3>
  {#if $account}
    <div class="set-dict">
      <span class="set-label">Connected as {$account.name}</span>
      <button onclick={() => void hardcover.disconnect()}>Disconnect</button>
    </div>
    <p class="set-note">Open a book's menu and choose “Reading status” to match it. Bard sends the progress of matched books that you are reading on Hardcover.</p>
  {:else}
    <p class="set-note hc-lead">{$signedOut ? 'Hardcover ended the connection. Connect again to go on.' : 'Keep your reading status and progress on hardcover.app up to date from Bard. Only books you match are sent.'}</p>
    <Connect {hardcover} />
  {/if}
</section>
