<script lang="ts">
  /** Plan 5: at a glance, whether a book is matched on Hardcover and its reading goes there. Nothing for one that isn't. */
  import Icon from '../../icons/Icon.svelte';
  import { syncSigns } from '../../stores/syncSigns';

  let {
    bookId,
    words = false,
    /** Something around it says it already. */
    silent = false,
    size = 15,
    class: cls = '',
  }: { bookId: string; words?: boolean; silent?: boolean; size?: number; class?: string } = $props();

  const sign = $derived($syncSigns[bookId]);
</script>

{#if sign}
  <span class={['hc-mark', `hc-mark-${sign.kind}`, cls]} title={sign.text}>
    <Icon name={sign.kind === 'on' ? 'sync' : 'sync-off'} {size} label={words || silent ? undefined : sign.text} />
    {#if words}<span>{sign.text}</span>{/if}
  </span>
{/if}
