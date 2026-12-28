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
  const start = (): number => value ?? from ?? limits.from;
  const text = $derived(value === null ? '' : `${String(value).replace('-', '−')}`);

  let timer: ReturnType<typeof setTimeout> | undefined;
  function step(by: 1 | -1): void {
    onChange(value === null ? start() : fitted(key, start() + by * limits.step));
  }
  /** The buttons were held: the click that ends it isn't one more step. */
  let held = false;
  function hold(by: 1 | -1): void {
    stop();
    held = false;
    const again = (): void => {
      held = true;
      if (value !== null && (by < 0 ? value <= limits.from : value >= limits.to)) return;
      step(by);
      timer = setTimeout(again, AGAIN_MS);
    };
    timer = setTimeout(again, HELD_MS);
  }
  const stop = (): void => clearTimeout(timer);
  function press(by: 1 | -1): void {
    if (!held) step(by);
    held = false;
  }
  $effect(() => stop);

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
      disabled={value !== null && value <= limits.from}
      onclick={() => press(-1)}
      onpointerdown={() => hold(-1)}
      onpointerup={stop}
      onpointerleave={stop}
      onpointercancel={stop}>−</button>
    <label>
      <input type="text" inputmode="decimal" aria-labelledby={id} value={text} placeholder="–" onchange={typed} onfocus={(e) => e.currentTarget.select()} />
      {#if unit && value !== null}<span>{unit}</span>{/if}
    </label>
    <button
      aria-label={`${name}: more`}
      disabled={value !== null && value >= limits.to}
      onclick={() => press(1)}
      onpointerdown={() => hold(1)}
      onpointerup={stop}
      onpointerleave={stop}
      onpointercancel={stop}>+</button>
  </div>
</div>
