<script lang="ts">
  /** Plan 9: the part of a book that Bard didn't see. The reader may say roughly how it went. */
  import type { Share } from '../../../core/stats/sums';
  import { getAppContext } from '../../stores/app';

  let { bookId, share }: { bookId: string; share: Share } = $props();

  const whole = $derived(Math.max(1, Math.round(share.skipped + share.unseen)));
  const why = $derived(
    share.unseen < 1 ? 'the pages were skipped'
    : share.skipped < 1 ? 'it is from before counting, or from a Bard that doesn’t count yet'
    : `${Math.round(share.unseen)}% is from before counting, or from a Bard that doesn’t count yet, and ${Math.round(share.skipped)}% was skipped`,
  );
  let listened = $state(0);
  let read = $state(0);
  let isOpen = $state(false);
  let failed = $state(false);

  function edit(): void {
    const { guess } = share;
    const fits = guess ? Math.min(1, whole / (guess.listened + guess.read)) : 0;
    listened = Math.round((guess?.listened ?? 0) * fits);
    read = Math.min(whole - listened, Math.round((guess?.read ?? 0) * fits));
    isOpen = true;
  }
  function set(l: number, r: number): void {
    [listened, read] = [l, r];
  }
  async function store(guess: { listened: number; read: number } | null): Promise<void> {
    failed = false;
    try {
      await getAppContext()!.stats.store.mark(bookId, { guess });
      isOpen = false;
      void getAppContext()!.stats.sync();
    } catch {
      failed = true;
    }
  }
</script>

<div class="stat-gap" data-no-drag>
  {#if isOpen}
    <p>Of the {whole}% Bard didn’t see, roughly:</p>
    <div class="stat-acts">
      <button onclick={() => set(whole, 0)}>All listened</button>
      <button onclick={() => set(0, whole)}>All read</button>
      <button onclick={() => set(Math.round(whole / 2), whole - Math.round(whole / 2))}>Half and half</button>
    </div>
    <label><span><i class="stat-key heard"></i>Listened</span><span>{listened}%</span>
      <input type="range" min="0" max={whole} value={listened} oninput={(e) => set(+e.currentTarget.value, Math.min(read, whole - +e.currentTarget.value))} />
    </label>
    <label><span><i class="stat-key read"></i>Read</span><span>{read}%</span>
      <input type="range" min="0" max={whole} value={read} oninput={(e) => set(Math.min(listened, whole - +e.currentTarget.value), +e.currentTarget.value)} />
    </label>
    <div class="stat-split" aria-hidden="true">
      <i class="heard" style:flex={listened}></i><i class="read" style:flex={read}></i><i class="skipped" style:flex={whole - listened - read}></i>
    </div>
    <p class="stat-note">{whole - listened - read}% not gone through. No time is added.</p>
    <div class="stat-acts">
      <button class="primary" onclick={() => void store(listened + read > 0 ? { listened, read } : null)}>Save</button>
      <button onclick={() => (isOpen = false)}>Cancel</button>
    </div>
  {:else if share.guess}
    <p>You said about {Math.round(share.guess.listened)}% of the book was listened to and {Math.round(share.guess.read)}% read in the parts Bard didn’t see.</p>
    <div class="stat-acts"><button onclick={edit}>Change</button><button onclick={() => void store(null)}>Remove my estimate</button></div>
  {:else}
    <p>Bard didn’t see you go through {whole}% of this book: {why}. If you did, say roughly how.</p>
    <div class="stat-acts"><button onclick={edit}>Set it roughly</button></div>
  {/if}
  {#if failed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}
</div>
