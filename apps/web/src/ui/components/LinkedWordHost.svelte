<script lang="ts">
  /** A word that the reader held on an e-ink screen: here it shows in colour. */
  import { getAppContext } from '../stores/app';

  /** A phone in a pocket shows it when it comes out, and not an hour later. */
  const FRESH_MS = 2 * 60_000;
  const LONGEST = 100;
  const ctx = getAppContext();
  let asked = $state.raw<{ word: string; language: string; at: number } | null>(null);
  let isLoaded = $state(false);

  $effect(() =>
    ctx?.links?.onWord((_, w) => {
      if (w.t !== 'word' || !ctx.dictionary || typeof w.word !== 'string' || !w.word || w.word.length > LONGEST) return;
      asked = { word: w.word, language: typeof w.language === 'string' ? w.language.slice(0, 20) : '', at: Date.now() };
      isLoaded = true;
    }),
  );
  const onVisible = (): void => {
    if (document.visibilityState === 'visible' && asked && Date.now() - asked.at > FRESH_MS) asked = null;
  };
</script>

<svelte:document onvisibilitychange={onVisible} />

{#if isLoaded && ctx?.dictionary}
  {@const { dictionary } = ctx}
  {#await import('./LinkedWord.svelte') then { default: LinkedWord }}<LinkedWord {dictionary} {asked} onClose={() => (asked = null)} />{:catch}{/await}
{/if}
