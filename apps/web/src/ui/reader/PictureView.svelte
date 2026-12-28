<script lang="ts">
  /** Plan 4.2 Task 6: a picture of the book, as large as the screen, and larger. */
  import Icon from '../icons/Icon.svelte';
  import { zoomable, type Zoomed } from './zoom';

  /** `outside`: it is on somebody else's site, which hears nothing of this one or of the reader. */
  let { src, alt, outside = false, onClose }: { src: string; alt: string; outside?: boolean; onClose: () => void } = $props();

  let at = $state<Zoomed>({ scale: 1, x: 0, y: 0 });
  let button: HTMLButtonElement;

  $effect(() => {
    const before = document.activeElement;
    button.focus();
    return () => {
      if (before instanceof HTMLElement && document.contains(before)) before.focus({ preventScroll: true });
    };
  });
</script>

<div class="reader-picture" role="dialog" aria-modal="true" aria-label={alt || 'Picture'}>
  <div class="reader-picture-area" {@attach zoomable(8, (z) => (at = z))}>
    <img {...outside ? { crossorigin: 'anonymous' as const, referrerpolicy: 'no-referrer' as const } : {}} {src} {alt} draggable="false" style:transform={`translate(${at.x}px, ${at.y}px) scale(${at.scale})`} />
  </div>
  <button
    class="reader-icon"
    aria-label="Close picture"
    bind:this={button}
    onclick={onClose}
    onkeydown={(e) => {
      if (e.key === 'Tab') e.preventDefault(); // there is nothing else here
    }}><Icon name="close" size={22} /></button>
</div>
