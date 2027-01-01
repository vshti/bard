<script lang="ts">
  import { waits } from '../returnFocus';
  // A bottom sheet (plan Task 16): modal panel over a backdrop. The Player
  // screen stacks several of these (speed / sleep / bookmarks / chapters /
  // menu); only the open one reacts to Escape.
  //
  // Plan 1.2 Task 9:
  // - H1: the panel is `position: fixed` above its backdrop (app.css), so it
  //   never joins the page flow and never moves what is under it.
  // - M5: opening focuses the first control (not a field marked `data-waits`, on a touch screen:
  //   its keyboard would cover what the sheet is opened for), Tab stays inside, closing
  //   returns focus to whatever opened it. Page scroll is locked meanwhile;
  //   `scrollbar-gutter: stable` keeps the page width.
  //
  // Plan 1.7 Task 4: dragged down it closes, by the same `onClose`.
  import { tick } from 'svelte';
  import { holdBackKey, panelDrag } from '../gestures/panelDrag';
  import { isTopOverlay, openLayer } from '../openLayers';
  import { isWide } from '../stores/layout';
  import Icon from '../icons/Icon.svelte';

  let {
    open = false,
    title = '',
    aside = '',
    clear = false,
    side = false,
    onClose = undefined,
    children,
  }: {
    open?: boolean;
    title?: string;
    /** Small text beside the title. */
    aside?: string;
    /** What is behind it can be seen: it changes with what is chosen here. */
    clear?: boolean;
    /** Plan 7: on a wide window it stands at the right side, as high as the window. */
    side?: boolean;
    onClose?: () => void;
    children?: import('svelte').Snippet;
  } = $props();

  let panel = $state<HTMLElement | null>(null);
  let opener: HTMLElement | null = null;

  const atSide = $derived(side && $isWide);
  const drag = $derived(panelDrag(atSide ? 'right' : 'down', () => onClose));
  /** Every other way to close it. */
  function close(): void {
    if (!drag.closing()) onClose?.();
  }

  /** Dragged and on its way out: `onClose` is about to come. */
  export function closing(): boolean {
    return drag.closing();
  }

  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled], [hidden]), select, textarea, [tabindex]:not([tabindex="-1"])';

  function focusables(): HTMLElement[] {
    return panel ? [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)] : [];
  }

  $effect(() => {
    if (!open) return;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.documentElement.classList.add('sheet-open');
    void tick().then(() => {
      // The close button is first in the DOM; start on the sheet's own content.
      const items = focusables();
      (items.find((el) => !el.classList.contains('sheet-close') && !waits(el)) ?? items[0])?.focus();
    });
    return () => {
      document.documentElement.classList.remove('sheet-open');
      const back = opener;
      opener = null;
      if (back && document.contains(back)) back.focus();
    };
  });

  $effect(() => (open ? openLayer(close, true) : undefined));

  function onKeydown(e: KeyboardEvent): void {
    if (!open) return;
    if (drag.closing()) {
      holdBackKey(e);
      return;
    }
    if (e.defaultPrevented || !isTopOverlay(close)) return; // for the menu over it
    if (e.key === 'Escape') {
      // It only drops the character being composed. Safari marks that by 229 alone.
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault(); // or the reader, which hears it after this, closes too
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = focusables();
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !panel?.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !panel?.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
  <div class={['sheet-backdrop', clear ? 'clear' : '']} onclick={close} aria-hidden="true" {@attach drag.backdrop}></div>
  <div class={['sheet', clear ? 'clear' : '', atSide && 'side']} role="dialog" aria-modal="true" aria-label={title} bind:this={panel} {@attach drag.panel}>
    <header class="sheet-head" {@attach drag.handle}>
      <h2 class="sheet-title">{title}</h2>
      {#if aside}<span class="sheet-aside">{aside}</span>{/if}
      <button class="sheet-close" aria-label="Close" onclick={close}><Icon name="close" size={18} /></button>
    </header>
    <div class="sheet-body">
      {@render children?.()}
    </div>
  </div>
{/if}
