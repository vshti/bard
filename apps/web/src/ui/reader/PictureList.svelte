<script lang="ts">
  /** The pictures of the book together. One from further on than the reader is stays covered until it is asked for. */
  import { NotOnDeviceError } from '../../core/reading/ebookFiles';
  import { isOrnament, type BookPicture } from '../../core/reading/pictures';
  import Icon from '../icons/Icon.svelte';
  import type { BookPictures } from './bookPictures';

  let {
    pictures,
    isKnown,
    pageOfPicture,
    nameOf,
    onOpen,
  }: {
    pictures: BookPictures;
    /** The reader has been where it is. */
    isKnown: (picture: BookPicture) => boolean;
    pageOfPicture: (picture: BookPicture) => number;
    nameOf: (picture: BookPicture) => string;
    onOpen: (picture: BookPicture, src: string) => void;
  } = $props();

  $effect(() => pictures.look());

  /** Uncovered by hand, while this list is open. */
  let bared = $state.raw<BookPicture[]>([]);
  let ornaments = $state.raw<BookPicture[]>([]);
  let away = $state.raw<BookPicture[]>([]);
  let urls = $state.raw(new Map<BookPicture, string>());

  const list = $derived(($pictures?.pictures ?? []).filter((p) => !ornaments.includes(p)));
  const known = $derived(list.filter(isKnown));
  const later = $derived(list.filter((p) => !isKnown(p)));
  const note = $derived.by(() => {
    if (!$pictures) return 'Looking for pictures…';
    const { notHere } = $pictures;
    const left = notHere === 0 ? '' : `${notHere === 1 ? "1 chapter isn't" : `${notHere} chapters aren't`} on this device yet and couldn't be looked through`;
    return [list.length ? '' : 'No pictures in this book', left].filter(Boolean).join('. ');
  });

  async function load(p: BookPicture): Promise<void> {
    if (urls.has(p)) return;
    try {
      const url = await pictures.urlOf(p);
      urls = new Map(urls).set(p, url);
      away = away.filter((a) => a !== p);
    } catch (err) {
      if (err instanceof NotOnDeviceError) away = [...away, p];
      else ornaments = [...ornaments, p]; // a damaged file is none
    }
  }
  /** Only what is on the screen, or nearly: a book can have hundreds. */
  const whenSeen = (p: BookPicture) => (node: HTMLElement) => {
    const near = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting) return;
      near.disconnect();
      void load(p);
    }, { rootMargin: '200px' });
    near.observe(node);
    return () => near.disconnect();
  };
  function check(p: BookPicture, { naturalWidth, naturalHeight }: HTMLImageElement): void {
    // One that was uncovered by hand doesn't vanish under the finger.
    if (!bared.includes(p) && isOrnament(naturalWidth, naturalHeight)) ornaments = [...ornaments, p];
  }
  function open(p: BookPicture): void {
    const url = urls.get(p);
    if (url) onOpen(p, url);
    else void load(p);
  }
</script>

{#snippet tile(p: BookPicture)}
  <li>
    <button class="reader-tile" onclick={() => open(p)} {@attach whenSeen(p)}>
      <span class="reader-tile-picture">
        {#if urls.has(p)}<img src={urls.get(p)} alt="" decoding="async" draggable="false" onload={(e) => check(p, e.currentTarget as HTMLImageElement)} onerror={() => (ornaments = [...ornaments, p])} />
        {:else if away.includes(p)}<small>Not on this device yet</small>{/if}
      </span>
      <span class="reader-tile-name">{nameOf(p)}</span>
      <small>Page {pageOfPicture(p)}</small>
    </button>
  </li>
{/snippet}

<p class="reader-note" role="status">{note}</p>
{#if known.length}
  <ul class="reader-tiles" aria-label="Pictures so far">
    {#each known as p (p)}{@render tile(p)}{/each}
  </ul>
{/if}
{#if later.length}
  <h3 class="reader-group">Later in the book</h3>
  <p class="reader-note">Covered, so that they give nothing away. Tap one to see it.</p>
  <ul class="reader-tiles" aria-label="Later in the book">
    {#each later as p (p)}
      {#if bared.includes(p)}{@render tile(p)}
      {:else}
        <li>
          <button class="reader-tile" aria-label={`Show the picture on page ${pageOfPicture(p)}`} onclick={() => {
            bared = [...bared, p];
            void load(p);
          }}>
            <span class="reader-tile-picture"><Icon name="eye-off" size={24} /></span>
            <small>Page {pageOfPicture(p)}</small>
          </button>
        </li>
      {/if}
    {/each}
  </ul>
{/if}
