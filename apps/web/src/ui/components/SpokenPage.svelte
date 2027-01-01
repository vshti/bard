<script lang="ts">
  /**
   * The text of an audiobook as a page, for a screen that lies beside the one that speaks: the sentence that is said is
   * marked, and the page turns when the voice comes to its end. Nothing rolls, so it suits an e-ink screen too. A tap on
   * a sentence has the voice go on from there.
   */
  import { tick, untrack } from 'svelte';
  import type { Sentence } from '../../core/reading/narration';
  import type { SpokenText } from '../../core/spoken/text';

  let { text, now, onPick }: {
    text: SpokenText;
    /** The one that is said. Null: this part isn't written down yet. */
    now: Sentence | null;
    onPick: (s: Sentence) => void;
  } = $props();

  /** More than any page holds. */
  const MOST = 120;
  /** A breath of this length begins a paragraph. */
  const BREATH_MS = 1_100;

  let box = $state<HTMLElement | null>(null);
  let size = $state(0);
  let from = $state(0);
  /** The first one that the page has no room for. */
  let to = $state(Infinity);

  interface Part {
    key: number;
    heading: string;
    sentences: Array<{ s: Sentence; words: string }>;
  }
  const parts = $derived.by(() => {
    const all: Part[] = [];
    let last: Sentence | null = null;
    for (let i = from; i < from + MOST; i++) {
      const s = text.sentence(i);
      if (!s) break;
      const isNew = s.place.chapter !== last?.place.chapter;
      if (isNew || !last || s.file !== last.file || s.beginMs - last.endMs >= BREATH_MS) {
        const begins = text.chapters[s.place.chapter]?.from === i;
        all.push({ key: i, heading: isNew && begins ? (text.chapters[s.place.chapter]?.title ?? '') : '', sentences: [] });
      }
      all.at(-1)!.sentences.push({ s, words: text.wordsOf([s])[0]! });
      last = s;
    }
    return all;
  });

  $effect(() => {
    const index = now?.index;
    if (index === undefined) return;
    if (index < untrack(() => from) || index >= to) {
      to = Infinity;
      from = index;
    }
  });

  $effect(() => {
    void [parts, size];
    let gone = false;
    void tick().then(() => {
      if (gone || !box) return;
      const { bottom } = box.getBoundingClientRect();
      const first = [...box.querySelectorAll<HTMLElement>('.spoken-line')].find((el) => el.getBoundingClientRect().bottom > bottom + 1);
      // One that is longer than the page has it all the same.
      to = first ? Math.max(from + 1, Number(first.dataset.index)) : Infinity;
    });
    return () => (gone = true);
  });
  $effect(() => {
    if (!box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => (size += 1));
    observer.observe(box);
    void document.fonts?.ready.then(() => (size += 1));
    return () => observer.disconnect();
  });
</script>

<div class="spoken-page" bind:this={box} role="group" aria-label="Text of the book">
  {#each parts as part (part.key)}
    {#if part.heading}<h2 class:is-past={part.key >= to}>{part.heading}</h2>{/if}
    <p>
      {#each part.sentences as { s, words } (s.index)}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions, a11y_no_static_element_interactions -->
        <span class={['spoken-line', { 'is-now': s.index === now?.index, 'is-past': s.index >= to }]} data-index={s.index} onclick={() => onPick(s)}>{words}</span>{' '}
      {/each}
    </p>
  {/each}
</div>

<style>
  .spoken-page {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    font-family: var(--serif);
    font-size: clamp(20px, 1.1vw + 14px, 30px);
    line-height: 1.5;
    color: var(--text-dim);
  }
  h2 {
    margin: 0 0 0.6em;
    font-size: 1.25em;
    font-weight: 500;
    color: var(--text);
  }
  p {
    margin: 0 0 0.7em;
  }
  .spoken-line {
    cursor: pointer;
    border-radius: 4px;
  }
  .is-now {
    color: var(--text);
    background: var(--glass-strong);
    box-shadow: 0 0 0 3px var(--glass-strong);
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  .is-past {
    visibility: hidden;
  }
  :global(html.e-ink) .spoken-page {
    color: var(--text);
  }
  :global(html.e-ink) .is-now {
    background: none;
    box-shadow: none;
    text-decoration: underline;
    text-decoration-thickness: 2px;
    text-underline-offset: 4px;
  }
</style>
