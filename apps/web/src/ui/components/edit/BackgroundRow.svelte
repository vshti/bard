<script lang="ts">
  // The user's own pictures behind the book on Home: one for wide windows, one for phones. Either can be missing.
  import type { BackgroundSide } from '../../../core/library/edits';
  import type { CoverDraft } from './coverDraft.svelte';

  let {
    drafts,
    stored,
    onDevice,
  }: {
    drafts: Record<BackgroundSide, CoverDraft>;
    /** The addresses of what is saved now. */
    stored: Partial<Record<BackgroundSide, string>>;
    onDevice: (draft: CoverDraft) => void;
  } = $props();

  const SLOTS: Array<{ side: BackgroundSide; name: string }> = [
    { side: 'wide', name: 'Computer' },
    { side: 'tall', name: 'Phone' },
  ];
  const slots = $derived(
    SLOTS.map(({ side, name }) => {
      const draft = drafts[side];
      return { side, name, draft, url: draft.cover === 'kept' ? stored[side] : draft.previewed?.url, has: !draft.isOriginal };
    }),
  );
</script>

<div class="edit-backgrounds" role="group" aria-labelledby="edit-backgrounds-name">
  <p class="edit-cover-name" id="edit-backgrounds-name">Background on Home</p>
  <div class="edit-bg-slots">
    {#each slots as { side, name, draft, url, has } (side)}
      <div class={['edit-bg', side]}>
        <div class="edit-bg-picture">
          {#if url}<img src={url} alt={`${name} background`} />{:else}<span>{draft.preparing ? 'Opening…' : has ? 'Saved' : 'None'}</span>{/if}
        </div>
        <p class="edit-note">{name}</p>
        <button type="button" aria-label={`${has ? 'Change' : 'Add'} ${name.toLowerCase()} background`} onclick={() => onDevice(draft)}>{has ? 'Change' : 'Add'}</button>
        {#if has}<button type="button" aria-label={`Remove ${name.toLowerCase()} background`} onclick={() => void draft.reset()}>Remove</button>{/if}
      </div>
    {/each}
  </div>
  <p class="edit-note">Best about 2400 × 800 for a computer and 1080 × 1600 for a phone. With only one, it's used on both. With none, Home has the cover's colours.</p>
</div>
