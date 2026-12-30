<script lang="ts">
  /** Plan 6.1: left of the page: what the sheets hold on a small screen. */
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import { LEAST_PX, PANEL_TABS, type PanelTab } from './panels';

  let {
    tab,
    onTab,
    onClose,
    width,
    most,
    onWidth,
    children,
  }: {
    tab: PanelTab;
    onTab: (tab: PanelTab) => void;
    onClose: () => void;
    width: number;
    most: number;
    /** It was let go at this width. */
    onWidth: (px: number) => void;
    children: Snippet;
  } = $props();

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

  // ---- its edge. Until it is let go only the panel changes, over the page: laying out a page takes a while.
  let held = $state<{ id: number; from: number; at: number } | null>(null);
  let dragged = $state<number | null>(null);
  const within = (px: number): number => Math.round(Math.max(LEAST_PX, Math.min(px, most)));

  function onGrab(e: PointerEvent): void {
    if (e.button !== 0 || held) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    held = { id: e.pointerId, from: e.clientX, at: width };
  }
  function onDrag(e: PointerEvent): void {
    if (held?.id === e.pointerId) dragged = within(held.at + e.clientX - held.from);
  }
  function onLetGo(e: PointerEvent): void {
    if (held?.id !== e.pointerId) return;
    const px = e.type === 'pointerup' ? dragged : null;
    held = dragged = null;
    if (px !== null && px !== width) onWidth(px);
  }
  function onEdgeKey(e: KeyboardEvent): void {
    const to = { ArrowLeft: width - 20, ArrowRight: width + 20, Home: LEAST_PX, End: most }[e.key];
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    if (within(to) !== width) onWidth(within(to));
  }
</script>

<aside class={['reader-side', dragged === null ? '' : 'dragged']} aria-label="Side panel" style:--dragged={dragged === null ? null : `${dragged}px`}>
  <div class="reader-side-head">
    <div class="reader-side-tabs" role="tablist" tabindex="-1" aria-label="Side panel" onkeydown={onKey}>
      {#each PANEL_TABS as id (id)}
        <button role="tab" data-name={NAMES[id]} id={`reader-tab-${id}`} aria-selected={tab === id} aria-controls="reader-side-body" tabindex={tab === id ? 0 : -1} onclick={() => onTab(id)}>{NAMES[id]}</button>
      {/each}
    </div>
    <button class="reader-icon" aria-label="Close side panel" onclick={onClose}><Icon name="close" size={18} /></button>
  </div>
  {#key tab}<div class={['reader-side-body', tab === 'pinned' ? 'whole' : '']} role="tabpanel" id="reader-side-body" aria-labelledby={`reader-tab-${tab}`}>
    {@render children()}
  </div>{/key}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class={['reader-side-edge', held ? 'held' : '']}
    role="separator"
    tabindex="0"
    aria-label="Width of the side panel"
    aria-orientation="vertical"
    aria-valuenow={dragged ?? width}
    aria-valuemin={LEAST_PX}
    aria-valuemax={most}
    onmousedown={(e) => e.preventDefault() /* the keys stay with the page */}
    onpointerdown={onGrab}
    onpointermove={onDrag}
    onpointerup={onLetGo}
    onpointercancel={onLetGo}
    onlostpointercapture={onLetGo}
    onkeydown={onEdgeKey}
  ></div>
</aside>
