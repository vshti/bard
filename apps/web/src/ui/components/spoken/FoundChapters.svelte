<script lang="ts">
  /** Of an audiobook without chapters of its own: those that Bard finds in its text. Nothing for all others. */
  import { readable } from 'svelte/store';
  import { getAppContext } from '../../stores/app';

  let { bookId, onText }: {
    bookId: string;
    /** In the player, where a text is still to be asked for. */
    onText?: () => void;
  } = $props();

  const ctx = getAppContext();
  const its = $derived(ctx?.chapterFinder?.of(bookId) ?? readable({ is: 'own' } as const));
  const written = ctx?.spoken?.books ?? readable(new Set<string>() as ReadonlySet<string>);
  const hasText = $derived($written.has(bookId));
  let isLooking = $state(false);
  let problem = $state('');

  async function act(job: () => Promise<unknown>, otherwise: string): Promise<void> {
    if (isLooking) return;
    isLooking = true;
    problem = '';
    await job().catch(() => (problem = otherwise));
    isLooking = false;
  }
  const find = (): Promise<void> => act(() => ctx!.chapterFinder.find(bookId), 'That didn’t work. The text has to be finished, and the first time Bard needs a connection for it.');
  const remove = (): Promise<void> => act(() => ctx!.chapterFinder.remove(bookId), "Bard couldn't store that on this device. Try again.");
</script>

{#if $its.is !== 'own' && (hasText || $its.is === 'found' || onText)}
  <div class="found-chapters">
    <p role="status">
      {#if isLooking}Looking for chapters…
      {:else if $its.is === 'found'}This book came without chapters. Bard found {$its.count} in its text.
      {:else if !hasText}This book has no chapters. Bard can find them in its text, once that is written down.
      {:else if $its.is === 'none'}This book has no chapters, and its text announces none.
      {:else}This book has no chapters. Bard can look for them in its text.{/if}
    </p>
    {#if $its.is === 'found'}<button disabled={isLooking} onclick={() => void remove()}>Remove them</button>
    {:else if !hasText}<button onclick={onText}>Write down the text</button>
    {:else}<button disabled={isLooking} onclick={() => void find()}>{$its.is === 'none' ? 'Look again' : 'Find chapters'}</button>{/if}
    {#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
  </div>
{/if}
