<script lang="ts">
  /** Plan 4.3.1: how the page looks, in four tabs. Each choice shows on the page at once. */
  import type { OwnFonts } from '../../app/ownFonts';
  import Sheet from '../components/Sheet.svelte';
  import { FONTS, type OwnFamily } from './fonts';
  import { columnsAt, fitted, LIMITS, resetTab, type Look, type NumberKey, type Tab } from './look';
  import { platformHas } from '../stores/app';
  import { CLEAR_EVERY, clearEvery, eInk, setClearEvery, setVolumeTurns, volumeTurns, type ClearEvery } from '../stores/eInk';
  import Choice from './look/Choice.svelte';
  import FontPicker from './look/FontPicker.svelte';
  import Stepper from './look/Stepper.svelte';
  import type { ScreenLight } from '../../platform/types';
  import Switch from './look/Switch.svelte';
  import { brightness, levelOf, setSlidesBrightness, slidesBrightness } from './brightness';
  import ThemeEditor from './look/ThemeEditor.svelte';
  import ThemePicker from './look/ThemePicker.svelte';
  import { MOST_THEMES, TEMPLATES, type Theme } from './themes';
  import { tick, untrack } from 'svelte';

  let {
    open,
    look,
    own,
    night,
    themes,
    families,
    fonts,
    width,
    height,
    isNarrated = false,
    canKeepAwake = false,
    hasSlide = false,
    screenLight = undefined,
    hasBattery = false,
    onChange,
    onThemes,
    onTry,
    onClose,
  }: {
    open: boolean;
    look: Look;
    /** Only for this book. */
    own: boolean;
    /** The page is dark now. */
    night: boolean;
    themes: Theme[];
    families: OwnFamily[];
    fonts?: OwnFonts;
    width: number;
    height: number;
    isNarrated?: boolean;
    canKeepAwake?: boolean;
    /** The device has a touchscreen. */
    hasSlide?: boolean;
    screenLight?: ScreenLight;
    hasBattery?: boolean;
    onChange: (look: Look, own: boolean) => void;
    onThemes: (themes: Theme[]) => void;
    /** Shows it on the page, and keeps nothing. Null: the chosen one again. */
    onTry: (theme: Theme | null) => void;
    onClose: () => void;
  } = $props();

  let tab = $state<Tab>('font');
  let editing = $state.raw<{ theme: Theme; isNew: boolean } | null>(null);
  let panel = $state<HTMLElement>();
  const tabs: Array<[Tab, string]> = [['font', 'Font'], ['layout', 'Layout'], ['colours', 'Colours'], ['page', 'Page']];

  function set(change: Partial<Look>): void {
    const next = { ...look, ...change };
    // The smallest size is never above the size.
    next.least = Math.min(next.least, next.size);
    onChange(next, own);
  }
  const CLEAR_NAMES: Record<ClearEvery, string> = { never: 'Never', '5': '5', '10': '10', '20': '20', chapter: 'Chapter' };
  /** How bright the device is by itself: a page can't tell, and is not made brighter. */
  let ownLevel = $state(1);
  $effect(() => {
    if (open && tab === 'page' && $brightness === null) void screenLight?.now().then((now) => (ownLevel = levelOf(now)), () => {});
  });
  const setLevel = (level: number): void => brightness.set(!screenLight && level === 1 ? null : level);
  const canColumns = $derived(columnsAt({ columns: 4, size: 8 }, width, height) > 1);
  const isPaged = $derived(look.flow === 'pages');

  function edit(theme: Theme, isNew: boolean): void {
    editing = { theme, isNew };
    if (isNew) onTry(theme);
  }
  function endEdit(): void {
    if (!editing) return;
    editing = null;
    onTry(null);
    // What had the focus is gone.
    void tick().then(() => panel?.focus());
  }
  function save(theme: Theme): void {
    onThemes([...themes.filter((t) => t.id !== theme.id), theme]);
    set({ theme: theme.id });
    endEdit();
  }
  function remove(): void {
    const id = editing?.theme.id;
    onThemes(themes.filter((t) => t.id !== id));
    set({ theme: 'bard' });
    endEdit();
  }
  // Also when Back closes it.
  $effect(() => {
    if (!open) untrack(endEdit);
  });
  const newTheme = (): Theme => ({ id: `own-${crypto.randomUUID()}`, name: '', light: { ...TEMPLATES[0]!.light }, dark: { ...TEMPLATES[0]!.dark } });

  function onTabKey(e: KeyboardEvent): void {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const at = tabs.findIndex(([id]) => id === tab);
    tab = tabs[(at + by + tabs.length) % tabs.length]![0];
    (e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="tab"]')[tabs.findIndex(([id]) => id === tab)]?.focus();
  }
</script>

{#snippet number(name: string, key: NumberKey, unit = '', more: { orNull?: string; from?: number } = {})}
  <Stepper {name} {key} {unit} value={look[key]} {...more} onChange={(v) => set({ [key]: v } as Partial<Look>)} />
{/snippet}
{#snippet toggle(name: string, key: { [K in keyof Look]: Look[K] extends boolean ? K : never }[keyof Look], disabled = false)}
  <Switch {name} on={look[key]} {disabled} onChange={(on) => set({ [key]: on } as Partial<Look>)} />
{/snippet}

<Sheet {open} title="How the page looks" clear side {onClose}>
  {#if editing}
    <ThemeEditor theme={editing.theme} isNew={editing.isNew} {onTry} onSave={save} onDelete={remove} onCancel={endEdit} />
  {:else}
    <div class="look">
      <div class="sheet-tabs" role="tablist" tabindex="-1" aria-label="How the page looks" onkeydown={onTabKey}>
        {#each tabs as [id, name] (id)}
          <button role="tab" id={`look-tab-${id}`} aria-selected={tab === id} aria-controls="look-panel" tabindex={tab === id ? 0 : -1} onclick={() => (tab = id)}>{name}</button>
        {/each}
      </div>
      <div role="tabpanel" id="look-panel" tabindex="-1" bind:this={panel} aria-labelledby={`look-tab-${tab}`}>
        {#if tab === 'font'}
          <div class="look-row">
            <span class="look-name" id="look-size">Size</span>
            <div class="look-group" role="group" aria-labelledby="look-size">
              <button aria-label="Smaller" disabled={look.size <= LIMITS.size.from} onclick={() => set({ size: fitted('size', look.size - 1) })}><span class="look-small">A</span></button>
              <output class="look-size" aria-live="polite">{look.size}</output>
              <button aria-label="Larger" disabled={look.size >= LIMITS.size.to} onclick={() => set({ size: fitted('size', look.size + 1) })}><span class="look-large">A</span></button>
            </div>
          </div>
          {@render number('Smallest size', 'least', 'px')}
          {@render number('Weight', 'weight')}
          <FontPicker chosen={look.font} {families} {fonts} onChoose={(font) => set({ font })} />
          <Choice
            name="For code"
            value={look.code}
            options={[['device', "Device's"], ...Object.entries(FONTS).filter(([, f]) => f.kind === 'code').map(([id, f]) => [id, f.name] as [string, string])]}
            onChange={(code) => set({ code })} />
        {:else if tab === 'layout'}
          {@render number('Line spacing', 'lines')}
          {@render number('Paragraph gap', 'paragraph', 'em', { orNull: "Book's", from: 0.6 })}
          {@render number('First line', 'indent', 'em', { orNull: "Book's", from: 1.5 })}
          {@render number('Word spacing', 'words', 'px')}
          {@render number('Letter spacing', 'letters', 'px')}
          <Choice name="Edges" value={look.align} options={[['even', 'Even'], ['left', 'Left']]} onChange={(align) => set({ align })} />
          {@render toggle('Hyphens', 'hyphens')}
          <h3 class="look-kind">Margins</h3>
          {@render number('Top', 'top', 'px')}
          {@render number('Bottom', 'bottom', 'px')}
          {@render number('Left', 'left', 'px')}
          {@render number('Right', 'right', 'px')}
          {@render number('Line width', 'columnWidth', 'px', { orNull: 'By letters', from: fitted('columnWidth', 36 * look.size) })}
          {#if isPaged}{@render number('Page height', 'columnHeight', 'px')}{/if}
          {#if isPaged && canColumns}
            <h3 class="look-kind">Columns</h3>
            {@render number('At most', 'columns')}
            {#if look.columns > 1}{@render number('Between them', 'gap', 'px')}{/if}
          {/if}
        {:else if tab === 'colours'}
          {#if $eInk}
            <Choice name="Page" value={look.inkNight} options={[[false, 'Black on white'], [true, 'White on black']]} onChange={(inkNight) => set({ inkNight })} />
          {:else}
          <Choice name="Page" value={look.mode} options={[['light', 'Light'], ['dark', 'Dark'], ['auto', 'As device']]} onChange={(mode) => set({ mode })} />
          <ThemePicker chosen={look.theme} {night} own={themes} onChoose={(theme) => set({ theme })} onEdit={(t) => edit(t, false)} onNew={themes.length < MOST_THEMES ? () => edit(newTheme(), true) : undefined} />
          {@render toggle("Keep the book's own colours", 'bookColours')}
          {@render toggle('Invert pictures on a dark page', 'invert')}
          {/if}
          {#if isNarrated && $eInk}{@render toggle('Mark the spoken sentence', 'voiceMark')}
          {:else if isNarrated}
            <Choice name="Spoken sentence" value={look.voiceMark ? look.voiceColour : 'plain'} options={[['shade', 'Shaded'], ['text', 'Coloured'], ['plain', 'Plain']]} onChange={(how) => set(how === 'plain' ? { voiceMark: false } : { voiceMark: true, voiceColour: how })} />
            {@render toggle('Dim the rest of the page', 'voiceDim')}
          {/if}
        {:else}
          <Choice name="Page" value={look.flow} options={[['pages', 'Pages'], ['scrolling', 'Scrolling']]} onChange={(flow) => set({ flow })} />
          {#if isPaged && $eInk}
            <Choice name="Clear the screen" value={$clearEvery} options={CLEAR_EVERY.map((every): [ClearEvery, string] => [every, CLEAR_NAMES[every]])} onChange={setClearEvery} />
            <p class="look-note">Every so many pages, or at each chapter. It takes away the traces of old pages.</p>
            {@render toggle('Swipe to turn', 'swipeTurns')}
          {:else if isPaged}
            <Choice name="Turning" value={look.animate} options={[[true, 'Slides'], [false, 'At once']]} onChange={(animate) => set({ animate })} />
            {@render toggle('Swipe to turn', 'swipeTurns')}
          {:else}
            {@render toggle('Hide the scroll bar', 'hideScrollbar')}
          {/if}
          {#if $platformHas.phoneSettings}<Switch name="Volume buttons turn pages" on={$volumeTurns} onChange={setVolumeTurns} />{/if}
          {@render toggle('Tap the sides to turn', 'tapTurns')}
          {@render toggle('Both sides go forward', 'bothForward', !look.tapTurns)}
          {@render toggle('Swap the sides', 'swapSides', !look.tapTurns || look.bothForward)}
          {#if !$eInk}
            <label class="look-row">
              <span class="look-name">Brightness</span>
              <input class="look-range" type="range" min="0" max="100" value={Math.round(($brightness ?? ownLevel) * 100)} oninput={(e) => setLevel(Number(e.currentTarget.value) / 100)} />
            </label>
            {#if hasSlide}<Switch name="Slide at the sides for brightness" on={$slidesBrightness} disabled={!isPaged} onChange={setSlidesBrightness} />{/if}
            {#if $brightness !== null}<button class="look-wide" onclick={() => brightness.set(null)}>Back to the screen's own brightness</button>{/if}
          {/if}
          {#if canKeepAwake}{@render toggle('Keep the screen on', 'awake')}{/if}
          <h3 class="look-kind">Above and below the text</h3>
          {@render toggle('Title and chapter above', 'head')}
          <Choice name="Progress" value={look.progress} options={[['percent', 'Percent'], ['page', 'Page'], ['off', 'Off']]} onChange={(progress) => set({ progress })} />
          {@render toggle('Pages left in chapter', 'pagesLeft')}
          {@render toggle('Time left in chapter', 'timeLeft')}
          <Choice name="Clock" value={look.clock} options={[['off', 'Off'], ['24', '24 h'], ['12', '12 h']]} onChange={(clock) => set({ clock })} />
          {#if hasBattery}{@render toggle('Battery', 'battery')}{/if}
          {@render toggle('Progress bar', 'bar')}
          {@render number('Text size', 'lineSize', 'px')}
          {#if !$eInk}{@render number('Strength', 'lineOpacity')}{/if}
        {/if}
      </div>
      <div class="look-end">
        <Switch name="Only for this book" on={own} onChange={(only) => onChange(look, only)} />
        <button class="look-wide" onclick={() => onChange(resetTab(look, tab), own)}>Reset “{tabs.find(([id]) => id === tab)![1]}”</button>
      </div>
    </div>
  {/if}
</Sheet>
