<script lang="ts">
  // Plan 1.3 Task 2: the one menu component for every book/series menu.
  // Renders a Popover on wide screens, a Sheet on narrow screens.
  // Plan 1.3 Task 7: wide + no anchor still falls back to the Sheet —
  // Popover.measure() returns early without an anchor and the panel would
  // sit at {0, 0} (the player bar opens sheets anchor-less).
  import { isWide } from '../stores/layout';
  import Popover from './Popover.svelte';
  import Sheet from './Sheet.svelte';

  let {
    open = false,
    anchor = null,
    title = '',
    clear = false,
    onClose = undefined,
    children,
  }: {
    open?: boolean;
    anchor?: HTMLElement | null;
    title?: string;
    /** As in Sheet. */
    clear?: boolean;
    onClose?: () => void;
    children?: import('svelte').Snippet;
  } = $props();
</script>

{#if $isWide && anchor !== null}
  <Popover {open} {anchor} label={title} {onClose}>
    {@render children?.()}
  </Popover>
{:else}
  <Sheet {open} title={title} {clear} {onClose}>
    {@render children?.()}
  </Sheet>
{/if}