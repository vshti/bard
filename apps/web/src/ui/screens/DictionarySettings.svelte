<script lang="ts">
  /** Plan 4.4: where words are looked up. */
  import { onMount } from 'svelte';
  import { FOLDER, KeepError, type Dictionary, type FoundDictionary, type KeepProblem } from '../../app/dictionary';
  import { formatBytes } from '../stores/app';

  let { dictionary }: { dictionary: Dictionary } = $props();
  const { isOnline, kept } = $derived(dictionary);

  let found = $state.raw<FoundDictionary[] | null>(null);
  let looking = $state(false);
  let problem = $state('');
  let keeping = $state.raw<{ id: string; share: number; stop: AbortController } | null>(null);
  const offered = $derived((found ?? []).filter((f) => !$kept.some((k) => k.id === f.id)));

  const WHY: Record<KeepProblem, string> = {
    offline: "Google Drive didn't answer. Try again with a connection.",
    large: 'This dictionary is too large for Bard.',
    full: 'There is no room left on this device.',
    damaged: "Bard can't read this dictionary.",
  };

  onMount(() => {
    void dictionary.load();
    return () => keeping?.stop.abort();
  });

  async function look(): Promise<void> {
    looking = true;
    problem = '';
    try {
      found = await dictionary.findInDrive();
    } catch {
      problem = WHY.offline;
    } finally {
      looking = false;
    }
  }

  async function keep(f: FoundDictionary): Promise<void> {
    const stop = new AbortController();
    problem = '';
    keeping = { id: f.id, share: 0, stop };
    try {
      await dictionary.keep(f, stop.signal, (share) => (keeping = { id: f.id, share, stop }));
    } catch (err) {
      if (!stop.signal.aborted) problem = WHY[err instanceof KeepError ? err.why : 'offline'];
    } finally {
      keeping = null;
    }
  }
  const drop = (id: string): Promise<void> => dictionary.drop(id).catch(() => void (problem = "This dictionary couldn't be removed."));
</script>

<section class="set-part">
  <h3>Dictionary</h3>
  <label class="set-check">
    <input type="checkbox" aria-describedby="online-note" checked={$isOnline} onchange={(e) => void dictionary.setOnline(e.currentTarget.checked).catch(() => {})} />
    <span>Look words up online</span>
  </label>
  <p class="set-note" id="online-note">Hold a word in an ebook to see what it means. Only that word is sent, to Wiktionary and Wikipedia; to Google only when you tap “Search Google”.</p>
  {#each $kept as k (k.id)}
    <div class="set-dict">
      <span class="set-label">{k.name}<small class="set-small">{k.words.toLocaleString('en')} words, {formatBytes(k.bytes)}</small></span>
      <button aria-label={`Remove ${k.name}`} onclick={() => void drop(k.id)}>Remove</button>
    </div>
  {/each}
  {#each offered as f (f.id)}
    <div class="set-dict">
      <span class="set-label">{f.name}<small class="set-small">In Drive, {formatBytes(f.bytes)}</small></span>
      {#if keeping?.id === f.id}
        <button onclick={() => keeping?.stop.abort()}>Stop, {Math.round(keeping.share * 100)}%</button>
      {:else}
        <button disabled={!!keeping} aria-label={`Keep ${f.name} on this device`} onclick={() => void keep(f)}>Keep</button>
      {/if}
    </div>
  {/each}
  <div class="set-dict">
    <span class="set-label">Your own dictionaries</span>
    <button disabled={looking || !!keeping} onclick={() => void look()}>{looking ? 'Looking…' : 'Find in Drive'}</button>
  </div>
  <p class="set-note">For words without a connection: StarDict files in a Drive folder named “{FOLDER}”.</p>
  <p class="notice" role="status">{problem || (found && !looking && offered.length === 0 ? ($kept.length ? 'No others were found.' : `No StarDict files were found in a folder named “${FOLDER}”.`) : '')}</p>
</section>
