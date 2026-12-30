<script lang="ts">
  /**
   * Plan 4.2 Task 7: pinned pages beside the text. The page in it is a view of its own, which nobody listens to:
   * nothing that happens here is a place in the book.
   */
  import { untrack } from 'svelte';
  import type { OpenedBook } from '../../app/reading';
  import type { TextPlace } from '../../core/reading/units';
  import Icon from '../icons/Icon.svelte';
  import type { Bookmark } from '../stores/app';
  import type { BookView, createBookView } from './bookView';
  import type { Drawn } from './look';

  let {
    opened,
    docked = false,
    pins,
    look,
    createView,
    placeOfMark,
    onGoTo,
    onUnpin,
    onPicture,
    onClose,
    onUsed,
  }: {
    opened: OpenedBook;
    /** In the side panel, which has a name and a cross of its own. */
    docked?: boolean;
    /** The last used first. */
    pins: Bookmark[];
    look: Drawn;
    createView: typeof createBookView;
    placeOfMark: (mark: Bookmark) => TextPlace;
    onGoTo: (mark: Bookmark) => void;
    onUnpin: (mark: Bookmark) => void;
    onPicture: (src: string, alt: string) => void;
    onClose: () => void;
    onUsed: (mark: Bookmark) => void;
  } = $props();

  const LARGEST_SCALE = 4;

  let chosen = $state<string | null>(null);
  let host = $state<HTMLElement>();
  let scale = $state(1);
  let missing = $state(false);
  let isHidden = $state(document.visibilityState === 'hidden');
  let view: BookView | null = null;
  const pin = $derived(pins.find((p) => p.id === chosen) ?? pins[0]);
  const pinId = $derived(pin?.id);

  /** One view, made anew when Bard comes back on the screen: hidden, it would only take memory. */
  $effect(() => {
    if (!host || isHidden) return;
    const { page, now } = untrack(() => ({ page: opened, now: look }));
    view = createView(host, page, { look: now, quiet: true });
    view.onZoom((factor) => (scale = Math.min(LARGEST_SCALE, Math.max(1, scale * factor))));
    view.onPicture(onPicture);
    view.onMissing(() => (missing = true));
    return () => {
      view?.destroy();
      view = null;
    };
  });
  $effect(() => {
    // After the view above, also a new one.
    if (!host || isHidden || pinId === undefined) return;
    untrack(() => {
      if (!pin) return;
      missing = false;
      scale = 1;
      void view?.show(placeOfMark(pin));
      onUsed(pin);
    });
  });
  $effect(() => {
    const now = look;
    untrack(() => view?.setLook(now));
  });
</script>

<svelte:document onvisibilitychange={() => (isHidden = document.visibilityState === 'hidden')} />

<section class={docked ? 'reader-docked' : 'reader-pane'} aria-label="Pinned pages">
  <div class="reader-pane-head">
    <div class="reader-tabs" role="tablist" aria-label="Pinned pages">
      {#each pins as p (p.id)}
        <button role="tab" aria-selected={p.id === pinId} onclick={() => (chosen = p.id)}>{p.name || p.note || 'Pinned page'}</button>
      {/each}
    </div>
    {#if !docked}<button class="reader-icon" aria-label="Close pinned page" onclick={onClose}><Icon name="close" size={20} /></button>{/if}
  </div>
  <div class="reader-pane-page" role="tabpanel">
    <div class="reader-pane-view" bind:this={host} style:height={`${100 / scale}%`} style:transform={scale > 1 ? `scale(${scale})` : null}></div>
    {#if missing}<p class="reader-message">This chapter isn't on this device yet. Connect to read on.</p>{/if}
  </div>
  {#if pin}
    <div class="reader-pane-foot">
      <button onclick={() => onGoTo(pin)}>Go to this page</button>
      <button onclick={() => onUnpin(pin)}>Unpin</button>
    </div>
  {/if}
</section>
