<script lang="ts">
  // Plan 4.1 Task 5: every cover in Bard. A cover is never cut: one of another
  // shape than its frame stands in the middle, whole, with the colours of its
  // own edges in the rest. One element, no filter and nothing that moves, so
  // it costs nothing on a slow screen. `class` gives the frame its size.
  // A frame of the shape `own` follows the cover: `--shape` is its width by its height.
  import type { Snippet } from 'svelte';
  import { isWide, ownShape, SAME_SHAPE, type CoverLook } from '../coverLook';
  import { coverLooks, coverUrls, heardCover, pairedBooks, placeholderGradient } from '../stores/app';

  let {
    bookId,
    title,
    shape = 'own',
    ebook = false,
    voice = false,
    class: frame = '',
    alt = undefined,
    picture = undefined,
    children = undefined,
  }: {
    bookId: string;
    title: string;
    shape?: 'own' | 'tall';
    /** An ebook's cover is tall also before it is known. */
    ebook?: boolean;
    /** Plan 4.3: where it stands for listening, a narrated ebook can have another cover. */
    voice?: boolean;
    class?: string;
    /** The name of the picture. Without one it is decoration, beside the title. */
    alt?: string;
    /** Shown in place of the book's cover; null: none. */
    picture?: { url: string; look: CoverLook | null } | null;
    children?: Snippet;
  } = $props();

  const id = $derived(voice ? heardCover($coverUrls, bookId, $pairedBooks) : bookId);
  const url = $derived(picture === undefined ? $coverUrls[id] : picture?.url);
  const look = $derived(picture === undefined ? $coverLooks[id] : picture?.look);
  const frameShape = $derived(shape === 'tall' ? 2 / 3 : ownShape(look, ebook && id === bookId));
  /** The cover's shape by the frame's: below 1 it has bars left and right, above 1 at top and bottom. */
  const fit = $derived(look ? look.ratio / frameShape : undefined);
  const fills = $derived(fit !== undefined && Math.abs(fit - 1) <= SAME_SHAPE);
  const sides = $derived(look && fit && !fills ? gradient(look, fit) : undefined);

  /** Each bar in one colour; from one to the other behind the cover. Where the colours are of the other two edges, all along the bars. */
  function gradient({ ratio, sides: [from, to] }: CoverLook, fit: number): string {
    const wide = isWide(ratio);
    const bar = wide === fit > 1 ? 50 * (1 - Math.min(fit, 1 / fit)) : 0;
    return `linear-gradient(${wide ? 'to bottom' : 'to right'}, ${from} ${bar.toFixed(1)}%, ${to} ${(100 - bar).toFixed(1)}%)`;
  }

  const shapeStyle = $derived(shape === 'own' ? `--shape: ${frameShape.toFixed(4)}; ` : '');
  const classes = $derived(['cover-art', frame, shape, fills && 'fills', !url && 'placeholder']);
</script>

{#if url && alt !== undefined}
  <img class={classes} src={url} {alt} draggable="false" style={`${shapeStyle}${sides ? `background: ${sides}` : ''}`} />
{:else}
  <span
    class={classes}
    style={shapeStyle + (url ? `background-image: url("${url}")${sides ? `, ${sides}` : ''}` : `background: ${placeholderGradient(bookId)}`)}
    data-title={!url ? title : undefined}
    data-initial={!url ? (title.trim()[0]?.toUpperCase() ?? '') : undefined}
    role={alt !== undefined ? 'img' : undefined}
    aria-label={alt}
    aria-hidden={alt === undefined ? 'true' : undefined}
  >
    {@render children?.()}
  </span>
{/if}
