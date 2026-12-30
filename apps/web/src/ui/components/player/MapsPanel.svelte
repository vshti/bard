<script lang="ts">
  // Plan 6.4: the pictures and PDFs in an audiobook's folder. The book plays on. Beside the player on wide screens; on
  // others over it, with a button that pauses.
  import { untrack } from 'svelte';
  import type { Extra } from '../../../core/types';
  import type { PdfPages } from '../../../platform/types';
  import { ExtraError } from '../../../app/extras';
  import Icon from '../../icons/Icon.svelte';
  import { openLayer } from '../../openLayers';
  import { zoomable, type Zoomed } from '../../reader/zoom';
  import { getAppContext } from '../../stores/app';
  import { isWide } from '../../stores/layout';

  let { extras, playing, onClose }: { extras: Extra[]; playing: boolean; onClose: () => void } = $props();

  const ctx = getAppContext();
  /** Sharp also when it is enlarged a little. */
  const PAGE_PX = 2000;

  const WHOLE: Zoomed = { scale: 1, x: 0, y: 0 };

  let chosen = $state('');
  const extra = $derived(extras.find((e) => e.fileId === chosen) ?? extras[0]!);
  // Primitives: a refresh of the library makes the same list anew.
  const id = $derived(extra.fileId);
  const version = $derived(extra.version);

  let url = $state('');
  let share = $state(0);
  let problem = $state<'' | 'offline' | 'damaged'>('');
  let tries = $state(0);
  let pages = $state.raw<PdfPages | null>(null);
  let page = $state(0);
  let at = $state.raw<Zoomed>(WHOLE);
  let closeButton = $state<HTMLElement | null>(null);

  /** The browser shows it by itself; on an iPhone or iPad only its first page, so Drive is always offered too. */
  const showsPdf = typeof navigator !== 'undefined' && navigator.pdfViewerEnabled !== false;
  const inFrame = $derived(extra.kind === 'pdf' && !ctx?.readPdf);
  const driveUrl = $derived(`https://drive.google.com/file/d/${encodeURIComponent(id)}/view`);

  $effect(() => openLayer(onClose));
  $effect(() => {
    if (!$isWide) closeButton?.focus({ preventScroll: true });
  });

  function show(blob: Blob): void {
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(blob);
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
        } else show(blob);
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
    if (!doc) return;
    at = WHOLE;
    let gone = false;
    doc.page(index, PAGE_PX).then(
      (picture) => void (gone || show(picture)),
      () => void (gone || (problem = 'damaged')),
    );
    return () => void (gone = true);
  });

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && !e.defaultPrevented) onClose();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="maps-panel" role={$isWide ? 'region' : 'dialog'} aria-modal={$isWide ? undefined : 'true'} aria-label="Maps and PDFs">
  <header class="maps-head">
    {#if !$isWide}
      <button class="maps-icon" aria-label={playing ? 'Pause' : 'Play'} onclick={() => void ctx?.controller.togglePlay()}><Icon name={playing ? 'pause' : 'play'} size={22} /></button>
    {/if}
    <div class="maps-names">
      {#each extras as e (e.fileId)}
        <button aria-pressed={e.fileId === id} onclick={() => (chosen = e.fileId)}>{e.name}</button>
      {/each}
    </div>
    <button class="maps-icon" aria-label="Close maps" bind:this={closeButton} onclick={onClose}><Icon name="close" size={20} /></button>
  </header>
  <div class="maps-view">
    {#if problem}
      <div class="maps-say" role="status">
        <p>{problem === 'offline' ? "This file isn't on this device yet, and it needs a connection." : "Bard can't show this file."}</p>
        {#if problem === 'offline'}<button class="chip" onclick={() => (tries += 1)}>Try again</button>{/if}
      </div>
    {:else if inFrame && !showsPdf}
      <div class="maps-say"><p>This browser can't show a PDF here.</p></div>
    {:else if !url}
      <div class="maps-say" role="status"><p>Getting it from Drive… {share > 0 && share < 1 ? `${Math.round(share * 100)}%` : ''}</p></div>
    {:else if inFrame}
      <iframe title={extra.name} src={`${url}#navpanes=0&view=FitH`}></iframe>
    {:else}
      {#key `${id} ${page}`}
        <div class="maps-area" {@attach zoomable(8, (z) => (at = z))}>
          <img src={url} alt={extra.name} draggable="false" style:transform={`translate(${at.x}px, ${at.y}px) scale(${at.scale})`} />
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
  {:else if inFrame}
    <footer class="maps-foot"><a href={driveUrl} target="_blank" rel="noopener noreferrer">Open in Google Drive</a></footer>
  {/if}
</div>
