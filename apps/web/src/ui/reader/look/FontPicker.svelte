<script lang="ts">
  /** Plan 4.3.1: Bard's fonts, the device's, and files of the reader's own. Bookerly has to be the device's or the reader's. */
  import { BOOKERLY, FONTS, type FontKind, type OwnFamily } from '../fonts';
  import type { OwnFonts } from '../../../app/ownFonts';

  let { chosen, families, fonts, onChoose }: { chosen: string; families: OwnFamily[]; fonts: OwnFonts | undefined; onChoose: (id: string) => void } = $props();

  let input = $state<HTMLInputElement>();
  let needsBookerly = $state(false);
  let busy = $state(false);
  let said = $state('');

  const kinds: Array<[FontKind, string]> = [['serif', 'With serifs'], ['sans', 'Without serifs'], ['other', 'Easier letters']];
  const all = Object.entries(FONTS) as Array<[string, { name: string; kind: FontKind }]>;
  const mine = $derived(families.filter((f) => f.id !== BOOKERLY));
  const current = $derived(families.find((f) => f.id === chosen));

  async function choose(id: string): Promise<void> {
    said = '';
    needsBookerly = false;
    if (id === BOOKERLY && !families.some((f) => f.id === BOOKERLY) && !(await fonts?.isOnDevice('Bookerly'))) {
      needsBookerly = true;
      return;
    }
    onChoose(id);
  }

  async function add(files: FileList | null): Promise<void> {
    if (!files?.length || !fonts) return;
    busy = true;
    said = '';
    try {
      const { added, refused } = await fonts.add([...files]);
      const words = refused.map((r) => `${r.name}: ${r.why}`);
      const got = added[0];
      if (needsBookerly && got && !added.some((f) => f.id === BOOKERLY)) words.unshift(`This is ${got.name}, not Bookerly. It is in the list now.`);
      const next = needsBookerly ? added.find((f) => f.id === BOOKERLY) : got;
      if (next) {
        needsBookerly = false;
        onChoose(next.id);
      }
      said = words.join(' ');
    } catch {
      said = "The font couldn't be kept on this device.";
    } finally {
      busy = false;
      if (input) input.value = '';
    }
  }

  async function remove(family: OwnFamily): Promise<void> {
    onChoose('book');
    await fonts?.remove(family.id).catch(() => (said = "The font couldn't be removed."));
  }
</script>

{#snippet font(id: string, name: string)}
  <button aria-pressed={chosen === id} onclick={() => void choose(id)}>{name}</button>
{/snippet}

<div role="group" aria-label="Font">
  <div class="look-chips">{@render font('book', "Book's own")}</div>
  {#each kinds as [kind, title] (kind)}
    <h3 class="look-kind">{title}</h3>
    <div class="look-chips">
      {#each all.filter(([, f]) => f.kind === kind) as [id, f] (id)}{@render font(id, f.name)}{/each}
    </div>
  {/each}
  {#if mine.length}
    <h3 class="look-kind">Your own</h3>
    <div class="look-chips">{#each mine as f (f.id)}{@render font(f.id, f.name)}{/each}</div>
  {/if}
</div>
{#if needsBookerly}
  <p class="reader-note" role="status">Bookerly belongs to Amazon, so Bard can't bring it along. If you have its files, add them once: regular, bold and italic together. They are kept in your Drive for your other devices.</p>
{/if}
<div class="look-actions">
  {#if current}<button onclick={() => void remove(current)}>Remove {current.name}</button>{/if}
  <button disabled={busy || !fonts} onclick={() => input?.click()}>{busy ? 'Adding…' : 'Add font files'}</button>
</div>
<input bind:this={input} type="file" multiple hidden accept=".ttf,.otf,.woff,.woff2,font/*" aria-label="Font files" onchange={(e) => void add(e.currentTarget.files)} />
{#if said}<p class="reader-note" role="status">{said}</p>{/if}
