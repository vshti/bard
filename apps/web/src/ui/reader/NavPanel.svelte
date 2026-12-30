<script lang="ts">
  /** Plan 6.1: left of the page: what the sheets hold on a small screen. */
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import { PANEL_TABS, type PanelTab } from './panels';

  let { style, tab, onTab, onClose, children }: { style: string; tab: PanelTab; onTab: (tab: PanelTab) => void; onClose: () => void; children: Snippet } = $props();

  const NAMES: Record<PanelTab, string> = { contents: 'Contents', marks: 'Bookmarks', pinned: 'Pinned', search: 'Search' };

  function onKey(e: KeyboardEvent): void {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!by || e.altKey || e.ctrlKey || e.metaKey) return;
    // Beside the page an arrow turns it; on these it goes to the next.
    e.preventDefault();
    const next = (PANEL_TABS.indexOf(tab) + by + PANEL_TABS.length) % PANEL_TABS.length;
    onTab(PANEL_TABS[next]!);
    (e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  }
</script>

<aside class="reader-side left" {style} aria-label="Side panel">
  <div class="reader-side-head">
    <div class="reader-side-tabs" role="tablist" tabindex="-1" aria-label="Side panel" onkeydown={onKey}>
      {#each PANEL_TABS as id (id)}
        <button role="tab" id={`reader-tab-${id}`} aria-selected={tab === id} aria-controls="reader-side-body" tabindex={tab === id ? 0 : -1} onclick={() => onTab(id)}>{NAMES[id]}</button>
      {/each}
    </div>
    <button class="reader-icon" aria-label="Close side panel" onclick={onClose}><Icon name="close" size={18} /></button>
  </div>
  {#key tab}<div class={['reader-side-body', tab === 'pinned' ? 'whole' : '']} role="tabpanel" id="reader-side-body" aria-labelledby={`reader-tab-${tab}`}>
    {@render children()}
  </div>{/key}
</aside>
