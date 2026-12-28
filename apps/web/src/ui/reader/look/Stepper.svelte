<script lang="ts">
  /** Plan 4.3.1: a number in steps: by the buttons, which go on while they are held, or typed. */
  import { fitted, LIMITS, type NumberKey } from '../look';

  let {
    name,
    key,
    value,
    unit = '',
    from,
    orNull,
    onChange,
  }: {
    name: string;
    key: NumberKey;
    value: number | null;
    unit?: string;
    /** Where the steps start when it was left to the book. */
    from?: number;
    /** What it is called when it has no number. */
    orNull?: string;
    onChange: (value: number | null) => void;
  } = $props();

  const HELD_MS = 400;
  const AGAIN_MS = 90;
  const limits = $derived(LIMITS[key]);
  const id = $derived(`look-${key}`);
  const isLeast = $derived(value !== null && value <= limits.from);
  const isMost = $derived(value !== null && value >= limits.to);
  const start = (): number => value ?? from ?? limits.from;
  const text = $derived(value === null ? '' : `${String(value).replace('-', '−')}`);

  let timer: ReturnType<typeof setTimeout> | undefined;
  function step(by: 1 | -1): void {
    if (by < 0 ? isLeast : isMost) return stop();
    onChange(value === null ? start() : fitted(key, start() + by * limits.step));
  }
  /** The buttons were held: the click that ends it isn't one more step. */
  let held = false;
  function hold(by: 1 | -1, e: PointerEvent): void {
    stop();
    held = false;
    if (e.button !== 0) return;
    const again = (): void => {
      held = true;
      timer = setTimeout(again, AGAIN_MS);
      step(by);
    };
    timer = setTimeout(again, HELD_MS);
  }
  const stop = (): void => clearTimeout(timer);
  /** No click follows. */
  function leave(): void {
    stop();
    held = false;
  }
  function press(by: 1 | -1): void {
    if (!held) step(by);
    held = false;
  }
  $effect(() => stop);

  function onKey(e: KeyboardEvent): void {
    const by = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    step(by);
  }

  function typed(e: Event & { currentTarget: HTMLInputElement }): void {
    const number = parseFloat(e.currentTarget.value.replace(',', '.').replace('−', '-'));
    if (Number.isFinite(number)) onChange(fitted(key, number));
    e.currentTarget.value = text;
  }
</script>

<div class="look-row">
  <span class="look-name" {id}>{name}</span>
  {#if orNull}
    <button class="look-null" aria-pressed={value === null} aria-label={`${name}: ${orNull}`} onclick={() => onChange(value === null ? start() : null)}>{orNull}</button>
  {/if}
  <div class={['look-steps', value === null ? 'unset' : '']} role="group" aria-labelledby={id}>
    <button
      aria-label={`${name}: less`}
      aria-disabled={isLeast}
      onclick={() => press(-1)}
      onpointerdown={(e) => hold(-1, e)}
      onpointerup={stop}
      onpointerleave={leave}
      onpointercancel={leave}>−</button>
    <label>
      <input
        type="text"
        inputmode="decimal"
        role="spinbutton"
        aria-valuenow={value ?? undefined}
        aria-valuemin={limits.from}
        aria-valuemax={limits.to}
        aria-valuetext={value === null ? orNull : `${text} ${unit}`}
        onkeydown={onKey} aria-labelledby={id} value={text} placeholder="–" onchange={typed} onfocus={(e) => e.currentTarget.select()} />
      {#if unit && value !== null}<span>{unit}</span>{/if}
    </label>
    <button
      aria-label={`${name}: more`}
      aria-disabled={isMost}
      onclick={() => press(1)}
      onpointerdown={(e) => hold(1, e)}
      onpointerup={stop}
      onpointerleave={leave}
      onpointercancel={leave}>+</button>
  </div>
</div>
