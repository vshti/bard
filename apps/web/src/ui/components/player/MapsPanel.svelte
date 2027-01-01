<script lang="ts">
  // Plan 6.4: the pictures and PDFs in an audiobook's folder. The book plays on. Beside the player on wide screens; on
  // others over it, with a button that pauses.
  import { untrack } from 'svelte';
  import type { Extra } from '../../../core/types';
  import type { PdfPages } from '../../../platform/types';
  import { ExtraError } from '../../../app/extras';
  import Icon from '../../icons/Icon.svelte';
  import { isTopLayer, openLayer } from '../../openLayers';
  import { zoomable, type Zoomed } from '../../reader/zoom';
  import { getAppContext } from '../../stores/app';
  import { isWide } from '../../stores/layout';

  let { extras, playing, inside = false, onClose = () => {} }: { extras: Extra[]; playing: boolean; /** A part of a screen, not over it. */ inside?: boolean; onClose?: () => void } = $props();

  const ctx = getAppContext();
  /** Sharp also when it is enlarged a little. */
  const PAGE_PX = 2000;
  const PASSING_MS = 120;

  const WHOLE: Zoomed = { scale: 1, x: 0, y: 0 };

  const SAY = {
    offline: "This file isn't on this device yet, and it didn't come from Drive. Check your connection.",
    gone: 'This file is no longer in Drive, or this account may not open it.',
    damaged: "Bard can't show this.",
  };

  let chosen = $state('');
  const extra = $derived(extras.find((e) => e.fileId === chosen) ?? extras[0]!);
  // Primitives: a refresh of the library makes the same list anew.
  const id = $derived(extra.fileId);
  const version = $derived(extra.version);

  let url = $state('');
  let urlOf = $state('');
  /** Never the one of the file before, which is there for a moment after a choice. */
  const src = $derived(urlOf === id ? url : '');
  let share = $state(0);
  let problem = $state<'' | 'offline' | 'gone' | 'damaged'>('');
  let tries = $state(0);
  let pages = $state.raw<PdfPages | null>(null);
  let page = $state(0);
  let at = $state.raw<Zoomed>(WHOLE);
  let closeButton = $state<HTMLElement | null>(null);
  let panel = $state<HTMLElement | null>(null);

  /** The browser shows it by itself; on an iPhone or iPad only its first page, so Drive is always offered too. */
  const showsPdf = typeof navigator !== 'undefined' && navigator.pdfViewerEnabled !== false;
  const inFrame = $derived(extra.kind === 'pdf' && !ctx?.readPdf);
  const driveUrl = $derived(`https://drive.google.com/file/d/${encodeURIComponent(id)}/view`);

  const close = (): void => onClose();
  $effect(() => (inside ? undefined : openLayer(close)));
  $effect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if ((panel?.contains(document.activeElement) || document.activeElement === document.body) && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  });
  $effect(() => {
    if (!$isWide && !inside) closeButton?.focus({ preventScroll: true });
  });

  function show(of: string, blob: Blob): void {
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(blob);
    urlOf = of;
  }

  $effect(() => {
    void [id, version, tries];
    const wanted = untrack(() => extra);
    const stop = new AbortController();
    let doc: PdfPages | null = null;
    url = '';
    share = 0;
    problem = '';
    pages = null;
    page = 0;
    at = WHOLE;
    if (!ctx || (wanted.kind === 'pdf' && !ctx.readPdf && !showsPdf)) return;
    void (async () => {
      try {
        const blob = await ctx.extras.open(wanted, { signal: stop.signal, onProgress: (s) => (share = s) });
        if (stop.signal.aborted) return;
        if (wanted.kind === 'pdf' && ctx.readPdf) {
          doc = await ctx.readPdf(blob);
          if (stop.signal.aborted) doc.close();
          else pages = doc;
        } else show(wanted.fileId, blob);
      } catch (err) {
        if (!stop.signal.aborted) problem = err instanceof ExtraError ? err.why : 'damaged';
      }
    })();
    return () => {
      stop.abort();
      doc?.close();
      if (url) URL.revokeObjectURL(url);
    };
  });

  $effect(() => {
    const doc = pages;
    const index = page;
    const of = untrack(() => id);
    if (!doc) return;
    at = WHOLE;
    problem = ''; // one page that can't be drawn says nothing of the others
    let gone = false;
    // Pages that are only passed by aren't drawn.
    const timer = setTimeout(() => {
      doc.page(index, PAGE_PX).then(
        (picture) => void (gone || show(of, picture)),
        () => void (gone || (problem = 'damaged')),
      );
    }, PASSING_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  });

  /** Before a menu over the maps hears of it, and closes itself. */
  let isOurs = false;
  function beforeKeydown(e: KeyboardEvent): void {
    isOurs = e.key === 'Escape' && isTopLayer(close);
  }
  function onKeydown(e: KeyboardEvent): void {
    if (isOurs && !e.defaultPrevented) return close();
    if (e.key !== 'Tab' || $isWide || inside || !panel || !isTopLayer(close)) return;
    const items = [...panel.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], iframe')];
    const [first, last] = [items[0], items.at(-1)];
    const now = document.activeElement;
    const isOut = !panel.contains(now);
    if (e.shiftKey ? now === first || isOut : now === last || isOut) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  }
</script>

<svelte:window onkeydowncapture={beforeKeydown} onkeydown={onKeydown} />

<div class={['maps-panel', { inside }]} role={$isWide || inside ? 'region' : 'dialog'} aria-modal={$isWide || inside ? undefined : 'true'} aria-label="Maps and PDFs" bind:this={panel}>
  <header class="maps-head">
    {#if !$isWide && !inside}
      <button class="maps-icon" aria-label={playing ? 'Pause' : 'Play'} onclick={() => void ctx?.controller.togglePlay()}><Icon name={playing ? 'pause' : 'play'} size={22} /></button>
    {/if}
    <div class="maps-names">
      {#each extras as e (e.fileId)}
        <button aria-pressed={e.fileId === id} onclick={() => (chosen = e.fileId)}>{e.name}</button>
      {/each}
    </div>
    {#if !inside}<button class="maps-icon" aria-label="Close maps" bind:this={closeButton} onclick={close}><Icon name="close" size={20} /></button>{/if}
  </header>
  <div class="maps-view">
    {#if problem}
      <div class="maps-say" role="status">
        <p>{SAY[problem]}</p>
        {#if problem === 'offline'}<button class="chip" onclick={() => (tries += 1)}>Try again</button>{/if}
      </div>
    {:else if inFrame && !showsPdf}
      <div class="maps-say"><p>This browser can't show a PDF here.</p></div>
    {:else if !src}
      <div class="maps-say" role="status"><p>Getting it from Drive… {share > 0 && share < 1 ? `${Math.round(share * 100)}%` : ''}</p></div>
    {:else if inFrame}
      <iframe title={extra.name} src={`${src}#navpanes=0&view=FitH`}></iframe>
    {:else}
      {#key `${id} ${page}`}
        <div class="maps-area" {@attach zoomable(8, (z) => (at = z))}>
          <img {src} alt={extra.name} draggable="false" onerror={(e) => (e.currentTarget as HTMLImageElement).src === src && (problem = 'damaged')} style:transform={`translate(${at.x}px, ${at.y}px) scale(${at.scale})`} />
        </div>
      {/key}
    {/if}
  </div>
  {#if pages && pages.count > 1}
    <footer class="maps-foot">
      <button class="maps-icon" aria-label="Previous page" disabled={page === 0} onclick={() => (page -= 1)}><Icon name="chevron-left" size={20} /></button>
      <span>Page {page + 1} of {pages.count}</span>
      <button class="maps-icon" aria-label="Next page" disabled={page === pages.count - 1} onclick={() => (page += 1)}><Icon name="chevron-right" size={20} /></button>
    </footer>
  {:else if inFrame || problem === 'damaged'}
    <footer class="maps-foot"><a href={driveUrl} target="_blank" rel="noopener noreferrer">Open in Google Drive</a></footer>
  {/if}
</div>
