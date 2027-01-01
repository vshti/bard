<script lang="ts">
  import { waits } from '../returnFocus';
  // Plan 1.3 Task 2: a position:fixed popover anchored to an element.
  import { tick } from 'svelte';
  import { openLayer } from '../openLayers';
  import { placePopover, type DOMRectLike } from '../popover';

  let {
    open = false,
    anchor = null,
    label = '',
    onClose = undefined,
    children,
  }: {
    open?: boolean;
    anchor?: HTMLElement | null;
    label?: string;
    onClose?: () => void;
    children?: import('svelte').Snippet;
  } = $props();

  let panel = $state<HTMLElement | null>(null);
  let pos = $state<{ top: number; left: number }>({ top: 0, left: 0 });
  let opener: HTMLElement | null = null;

  function measure(): void {
    if (!anchor || !panel) return;
    const ar = anchor.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    const a: DOMRectLike = { top: ar.top, left: ar.left, right: ar.right, bottom: ar.bottom, width: ar.width, height: ar.height };
    const s = { width: pr.width || 200, height: pr.height || 150 };
    const vp = { width: window.innerWidth, height: window.innerHeight };
    const result = placePopover(a, s, vp);
    pos = { top: result.top, left: result.left };
  }

  $effect(() => (open ? openLayer(() => onClose?.(), true) : undefined));
  // A line that comes late, such as a download's size, must not push the last ones out of the window.
  $effect(() => {
    if (!panel || typeof ResizeObserver === 'undefined') return;
    const sized = new ResizeObserver(measure);
    sized.observe(panel);
    return () => sized.disconnect();
  });

  function onKeydown(e: KeyboardEvent): void {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault(); // or a sheet under it closes too
      e.stopPropagation();
      onClose?.();
    }
  }

  function onClickOutside(e: MouseEvent): void {
    if (!open || !panel) return;
    const target = e.target as Node;
    if (panel.contains(target)) return;
    if (anchor && anchor.contains(target)) return;
    onClose?.();
  }

  $effect(() => {
    if (!open) return;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void tick().then(() => {
      measure();
      // Focus the first focusable element inside the panel.
      const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';
      const items = panel ? [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)] : [];
      (items.find((el) => !waits(el)) ?? items[0])?.focus();
    });

    const onResize = () => measure();
    const onScroll = () => measure();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);

    // Close if anchor is removed from the DOM.
    const observer = new MutationObserver(() => {
      if (anchor && !document.contains(anchor)) onClose?.();
    });
    if (anchor) observer.observe(document.body, { childList: true, subtree: true });

    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      observer.disconnect();
      const back = opener;
      opener = null;
      if (back && document.contains(back)) back.focus();
    };
  });
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
  <div class="popover-backdrop" onclick={onClickOutside} aria-hidden="true"></div>
  <div
    class="popover"
    role="dialog"
    aria-label={label}
    bind:this={panel}
    style="top: {pos.top}px; left: {pos.left}px;"
  >
    {@render children?.()}
  </div>
{/if}