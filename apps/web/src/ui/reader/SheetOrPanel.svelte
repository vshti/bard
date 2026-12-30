<script lang="ts">
  /** Plan 6.1: what opens as a sheet on a small screen, and stands in the side panel on a large one. */
  import type { Snippet } from 'svelte';
  import Sheet from '../components/Sheet.svelte';

  let { docked, open, title, onClose, children }: { docked: boolean; open: boolean; title: string; onClose: () => void; children: Snippet } = $props();
</script>

{#if docked}
  {@render children()}
{:else}
  <Sheet {open} {title} {onClose}>{@render children()}</Sheet>
{/if}
