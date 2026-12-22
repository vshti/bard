<!--
  Plan 1.3 Task 1: the Bard icon component. One svg per name, drawn from
  `paths.ts` in the lyre's style (24 px grid, round caps, gentle curves).
  Pass `label` to expose it to assistive tech; otherwise it is aria-hidden.
-->
<script lang="ts">
  import { ICON_FILLED, ICON_PATHS } from './paths';
  import type { IconName } from './paths';

  let {
    name,
    size = 20,
    label,
    seconds,
  }: {
    name: IconName;
    size?: number;
    label?: string;
    /** For `back`/`forward`: the skip amount, drawn inside the ring. */
    seconds?: number;
  } = $props();

  const paths = $derived(ICON_PATHS[name]);
  const filled = $derived(ICON_FILLED.has(name));
</script>

<svg
  class="icon"
  data-icon={name}
  viewBox="0 0 24 24"
  width={size}
  height={size}
  fill="none"
  stroke="currentColor"
  stroke-width="1.75"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden={label ? undefined : 'true'}
  role={label ? 'img' : undefined}
  aria-label={label}
  focusable="false"
>
  {#each paths as d (d)}
    <path d={d} fill={filled ? 'currentColor' : 'none'} />
  {/each}
  {#if seconds !== undefined && (name === 'back' || name === 'forward')}
    <text
      x="12"
      y="15.6"
      text-anchor="middle"
      font-size={seconds > 99 ? 6.5 : 8.5}
      font-weight="700"
      fill="currentColor"
      stroke="none"
    >{seconds}</text>
  {/if}
</svg>