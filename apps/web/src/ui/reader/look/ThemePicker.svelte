<script lang="ts">
  /** Plan 4.3.1: the themes as they look now, light or dark, and the reader's own. */
  import { paletteNow, THEMES, type Theme } from '../themes';

  let { chosen, night, own, onChoose, onEdit, onNew }: { chosen: string; night: boolean; own: Theme[]; onChoose: (id: string) => void; onEdit: (theme: Theme) => void; onNew: (() => void) | undefined } = $props();
  const isChosen = (t: Theme): boolean => (t.id === chosen) || (t === THEMES[0] && ![...THEMES, ...own].some((o) => o.id === chosen));
  const shown = $derived([...THEMES, ...own].map((t) => ({ t, c: paletteNow(t, night).colours })));
</script>

<div class="look-themes" role="group" aria-label="Theme">
  {#each shown as { t, c } (t.id)}
    <button aria-pressed={isChosen(t)} style:background={c.bg} style:color={c.fg} onclick={() => onChoose(t.id)}>
      <span class="look-aa" style:color={c.acc} aria-hidden="true">Aa</span>
      <span class="look-theme-name">{t.name || 'No name'}</span>
    </button>
  {/each}
  {#if onNew}<button class="look-new" onclick={onNew}><span class="look-aa" aria-hidden="true">+</span><span class="look-theme-name">Your own</span></button>{/if}
</div>
{#each own.filter(isChosen) as t (t.id)}
  <button class="look-wide" onclick={() => onEdit(t)}>Change “{t.name || 'No name'}”</button>
{/each}
