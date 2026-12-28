<script lang="ts">
  /** Plan 4.2 Task 5: how the page looks. Each choice shows on the page at once. */
  import Sheet from '../components/Sheet.svelte';
  import { COLOURS, fontFamily, LARGEST, SMALLEST, type Look } from './look';

  let {
    open,
    look,
    own,
    canTwoColumns,
    isNarrated = false,
    onChange,
    onClose,
  }: {
    open: boolean;
    look: Look;
    /** Only for this book. */
    own: boolean;
    canTwoColumns: boolean;
    isNarrated?: boolean;
    onChange: (look: Look, own: boolean) => void;
    onClose: () => void;
  } = $props();

  const set = (change: Partial<Look>): void => onChange({ ...look, ...change }, own);

  const colours: Array<[Look['colour'], string]> = [['night', 'Night'], ['black', 'Black'], ['sepia', 'Sepia'], ['white', 'White']];
  const fonts: Array<[Look['font'], string]> = [
    ['book', "Book's own"], ['literata', 'Literata'], ['georgia', 'Georgia'], ['atkinson', 'Atkinson'], ['opendyslexic', 'OpenDyslexic'],
  ];
</script>

{#snippet choice<K extends keyof Look>(name: string, key: K, options: Array<[Look[K], string]>)}
  <div class="look-row">
    <span class="look-name" id={`look-${key}`}>{name}</span>
    <div class="look-group" role="group" aria-labelledby={`look-${key}`}>
      {#each options as [value, label] (value)}
        <button aria-pressed={look[key] === value} onclick={() => set({ [key]: value } as Partial<Look>)}>{label}</button>
      {/each}
    </div>
  </div>
{/snippet}

<Sheet {open} title="How the page looks" {onClose}>
  <div class="look">
    <div class="look-row">
      <span class="look-name" id="look-colour">Colour</span>
      <div class="look-colours" role="group" aria-labelledby="look-colour">
        {#each colours as [value, label] (value)}
          <button
            aria-pressed={look.colour === value}
            style:background={COLOURS[value].bg}
            style:color={COLOURS[value].fg}
            onclick={() => set({ colour: value })}>{label}</button>
        {/each}
      </div>
    </div>
    <div class="look-row">
      <span class="look-name" id="look-size">Size</span>
      <div class="look-group" role="group" aria-labelledby="look-size">
        <button aria-label="Smaller" disabled={look.size <= SMALLEST} onclick={() => set({ size: look.size - 1 })}><span class="look-small">A</span></button>
        <output class="look-size" aria-live="polite">{look.size}</output>
        <button aria-label="Larger" disabled={look.size >= LARGEST} onclick={() => set({ size: look.size + 1 })}><span class="look-large">A</span></button>
      </div>
    </div>
    <div class="look-row">
      <span class="look-name" id="look-font">Font</span>
      <div class="look-group look-fonts" role="group" aria-labelledby="look-font">
        {#each fonts as [value, label] (value)}
          <button aria-pressed={look.font === value} style:font-family={value === 'georgia' ? fontFamily(value) : null} onclick={() => set({ font: value })}>{label}</button>
        {/each}
      </div>
    </div>
    {@render choice('Lines', 'lines', [['tight', 'Tight'], ['normal', 'Normal'], ['airy', 'Airy']])}
    {@render choice('Margins', 'margins', [['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']])}
    {@render choice('Edges', 'align', [['even', 'Even'], ['left', 'Left']])}
    {@render choice('Hyphens', 'hyphens', [[true, 'On'], [false, 'Off']])}
    {@render choice('Page', 'flow', [['pages', 'Pages'], ['scrolling', 'Scrolling']])}
    {#if look.flow === 'pages'}
      {@render choice('Turning', 'animate', [[true, 'Slides'], [false, 'At once']])}
      {#if canTwoColumns}{@render choice('Columns', 'columns', [[1, 'One'], [2, 'Two']])}{/if}
    {/if}
    {#if isNarrated}
      <label class="look-own">
        <span>Mark the spoken sentence</span>
        <input type="checkbox" role="switch" checked={look.voiceMark} onchange={(e) => set({ voiceMark: e.currentTarget.checked })} />
      </label>
    {/if}
    <label class="look-own">
      <span>Only for this book</span>
      <input type="checkbox" role="switch" checked={own} onchange={(e) => onChange(look, e.currentTarget.checked)} />
    </label>
  </div>
</Sheet>
