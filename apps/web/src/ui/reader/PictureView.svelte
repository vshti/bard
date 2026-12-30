<script lang="ts">
  /** Plan 4.2 Task 6: a picture of the book, as large as the screen, and larger. */
  import Icon from '../icons/Icon.svelte';
  import { zoomable, type Zoomed } from './zoom';

  /** `outside`: it is on somebody else's site, which hears nothing of this one or of the reader. */
  let {
    src,
    alt,
    outside = false,
    page = undefined,
    isPinned = false,
    onGoTo = undefined,
    onPin = undefined,
    onClose,
  }: {
    src: string;
    alt: string;
    outside?: boolean;
    /** Where it is in the book. With it come its name and two buttons. */
    page?: number;
    isPinned?: boolean;
    onGoTo?: () => void;
    onPin?: () => void;
    onClose: () => void;
  } = $props();

  let at = $state<Zoomed>({ scale: 1, x: 0, y: 0 });
  let button: HTMLButtonElement;
  let view: HTMLElement;

  /** Tab stays here, also when a sheet lies below. */
  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    e.stopPropagation();
    const all = [...view.querySelectorAll('button')];
    all[(all.indexOf(document.activeElement as HTMLButtonElement) + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus();
  }

  $effect(() => {
    const before = document.activeElement;
    button.focus();
    return () => {
      if (before instanceof HTMLElement && document.contains(before)) before.focus({ preventScroll: true });
    };
  });
</script>

<div class={['reader-picture', page === undefined ? '' : 'placed']} role="dialog" tabindex="-1" aria-modal="true" aria-label={alt || 'Picture'} bind:this={view} onkeydown={onKey}>
  <div class="reader-picture-area" {@attach zoomable(8, (z) => (at = z))}>
    <img {...outside ? { crossorigin: 'anonymous' as const, referrerpolicy: 'no-referrer' as const } : {}} {src} {alt} draggable="false" style:transform={`translate(${at.x}px, ${at.y}px) scale(${at.scale})`} />
  </div>
  <button
    class="reader-icon"
    aria-label="Close picture"
    bind:this={button}
    onclick={onClose}><Icon name="close" size={22} /></button>
  {#if page !== undefined}
    <div class="reader-picture-foot">
      <p>{alt}</p>
      <button onclick={onGoTo}>Go to page {page}</button>
      <button aria-pressed={isPinned} onclick={onPin}><Icon name="pin" size={18} />{isPinned ? 'Pinned' : 'Pin'}</button>
    </div>
  {/if}
</div>
