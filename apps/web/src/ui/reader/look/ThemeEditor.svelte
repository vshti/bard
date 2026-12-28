<script lang="ts">
  /** Plan 4.3.1: a theme of the reader's own: three colours for a light page and three for a dark one. */
  import { contrast, TEMPLATES, type Palette, type Theme } from '../themes';

  let { theme, isNew, onTry, onSave, onDelete, onCancel }: {
    theme: Theme;
    isNew: boolean;
    /** Shown on the page while it is made. */
    onTry: (theme: Theme) => void;
    onSave: (theme: Theme) => void;
    onDelete: () => void;
    onCancel: () => void;
  } = $props();

  let root = $state<HTMLElement>();
  $effect(() => root?.focus());

  // svelte-ignore state_referenced_locally
  let made = $state<Theme>($state.snapshot(theme));
  const parts: Array<[keyof Palette, string]> = [['bg', 'Page'], ['fg', 'Text'], ['acc', 'Links']];
  const sides: Array<['light' | 'dark', string]> = [['light', 'Light'], ['dark', 'Dark']];
  const LEAST = 3;
  const hard = $derived(sides.filter(([side]) => contrast(made[side].bg, made[side].fg) < LEAST).map(([, name]) => name.toLowerCase()));

  function change(side: 'light' | 'dark', part: keyof Palette, colour: string): void {
    if (!/^#[0-9a-f]{6}$/i.test(colour)) return;
    made[side][part] = colour.toLowerCase();
    onTry($state.snapshot(made));
  }
  function start(from: Pick<Theme, 'light' | 'dark'>): void {
    made = { ...made, light: { ...from.light }, dark: { ...from.dark } };
    onTry($state.snapshot(made));
  }
</script>

<div class="look-editor" role="group" aria-label="Your theme" tabindex="-1" bind:this={root}>
  <input class="reader-search" aria-label="Name of the theme" maxlength="40" bind:value={made.name} placeholder="Name" />
  {#if isNew}
    <div class="look-row">
      <span class="look-name">Start from</span>
      <div class="look-starts">
        {#each TEMPLATES as t, i (i)}
          <button aria-label={`Colours ${i + 1}`} onclick={() => start(t)}><span style:background={t.light.bg} style:color={t.light.fg}>A</span><span style:background={t.dark.bg} style:color={t.dark.fg}>A</span></button>
        {/each}
      </div>
    </div>
  {/if}
  {#each sides as [side, sideName] (side)}
    <div class="look-row">
      <span class="look-name">{sideName}</span>
      <div class="look-colour-row">
        {#each parts as [part, partName] (part)}
          <label><input type="color" value={made[side][part]} oninput={(e) => change(side, part, e.currentTarget.value)} aria-label={`${sideName}: ${partName}`} /><span aria-hidden="true">{partName}</span></label>
        {/each}
      </div>
    </div>
  {/each}
  {#if hard.length}<p class="reader-note" role="status">The text is hard to read on the {hard.join(' and the ')} page.</p>{/if}
  <div class="look-actions">
    {#if !isNew}<button onclick={onDelete}>Delete</button>{/if}
    <button onclick={onCancel}>Cancel</button>
    <button class="reader-strong" onclick={() => onSave({ ...$state.snapshot(made), name: made.name.trim() || 'Your own' })}>Save</button>
  </div>
</div>
