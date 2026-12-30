<script lang="ts">
  // Bard mode: every small person, the bard first of all. Stands at 0,0; about 175 high.
  import Hat from './Hat.svelte';
  import Held from './Held.svelte';
  import type { Look } from './worlds';
  import type { Act } from './acts';

  let {
    look,
    act = 'idle',
    talking = false,
    walking = false,
    seated = false,
    size = 96,
    flip = false,
  }: { look: Look; act?: Act; talking?: boolean; walking?: boolean; seated?: boolean; size?: number; flip?: boolean } = $props();

  const closed = $derived(act === 'sleep' || act === 'strum' || act === 'bow');
  const wide = $derived(act === 'grand' || act === 'gasp' || act === 'cheer');
</script>

<svg
  class={['chibi', `act-${act}`, talking && 'talking', walking && 'walking', seated && 'seated']}
  viewBox="-90 -204 180 212"
  width={size * (180 / 212)}
  height={size}
  style:--c1={look.coat}
  style:--c2={look.trim}
  style:transform={flip ? 'scaleX(-1)' : undefined}
  aria-hidden="true"
>
  <g class="whole">
    {#if look.cape}
      <path class="cape" d="M-24 -66 C-58 -44 -60 -14 -52 -6 Q-26 4 0 -4 Q26 4 52 -6 C60 -14 58 -44 24 -66Z" fill={look.cape} stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
    {/if}
    {#if seated}
      <g class="dangle"><path d="M-14 -12 V10" stroke="#2b1b34" stroke-width="16" stroke-linecap="round" /><path d="M-14 -12 V8" stroke={look.legs} stroke-width="9" stroke-linecap="round" /><path d="M-24 4 H-6 V14 C-14 18 -26 18 -28 12Z" fill={look.boots} stroke="#2b1b34" stroke-width="3" stroke-linejoin="round" /></g>
      <g class="dangle two"><path d="M14 -12 V10" stroke="#2b1b34" stroke-width="16" stroke-linecap="round" /><path d="M14 -12 V8" stroke={look.legs} stroke-width="9" stroke-linecap="round" /><path d="M6 4 H24 L28 12 C26 18 14 18 6 14Z" fill={look.boots} stroke="#2b1b34" stroke-width="3" stroke-linejoin="round" /></g>
    {:else}
      <g class="leg"><path d="M-13 -22 V-8" stroke="#2b1b34" stroke-width="17" /><path d="M-13 -24 V-8" stroke={look.legs} stroke-width="10" /><path d="M-22 -11 H-5 V0 H-28 C-32 -6 -28 -9 -22 -11Z" fill={look.boots} stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" /></g>
      <g class="leg two"><path d="M13 -22 V-8" stroke="#2b1b34" stroke-width="17" /><path d="M13 -24 V-8" stroke={look.legs} stroke-width="10" /><path d="M5 -11 H22 C28 -9 32 -6 28 0 H5Z" fill={look.boots} stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" /></g>
    {/if}
    <g class="torso">
      <path d="M-24 -68 C-34 -50 -36 -28 -34 -18 Q0 -8 34 -18 C36 -28 34 -50 24 -68Z" fill={look.coat} stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
      <path d="M-35 -30 Q0 -20 35 -30 L34 -22 Q0 -12 -34 -22Z" fill={look.trim} />
      <path d="M0 -66 V-28" stroke={look.trim} stroke-width="3" />
      {#if look.scarf}<path d="M-24 -68 Q0 -54 24 -68 L26 -58 Q0 -44 -26 -58Z" fill={look.scarf} stroke="#2b1b34" stroke-width="3" stroke-linejoin="round" />{/if}
    </g>
    <g class="head">
      {#if look.hair !== 'none'}
        {#if look.style === 'long'}
          <path d="M-54 -116 C-60 -176 60 -176 54 -116 C62 -84 60 -58 48 -50 C40 -64 -40 -64 -48 -50 C-60 -58 -62 -84 -54 -116Z" fill={look.hair} stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
        {:else if look.style === 'bun'}
          <circle cx="0" cy="-168" r="18" fill={look.hair} stroke="#2b1b34" stroke-width="3.4" />
        {:else}
          <path d="M-56 -112 C-62 -172 62 -172 56 -112 C60 -96 54 -82 46 -78 L-46 -78 C-54 -82 -60 -96 -56 -112Z" fill={look.hair} stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
        {/if}
      {/if}
      <circle cx="-51" cy="-106" r="9" fill={look.skin} stroke="#2b1b34" stroke-width="3" /><circle cx="51" cy="-106" r="9" fill={look.skin} stroke="#2b1b34" stroke-width="3" />
      <path d="M-51 -116 C-51 -144 -30 -158 0 -158 C30 -158 51 -144 51 -116 C52 -84 30 -68 0 -68 C-30 -68 -52 -84 -51 -116Z" fill={look.skin} stroke="#2b1b34" stroke-width="3.4" />
      <ellipse cx="-34" cy="-90" rx="9" ry="5.5" fill="#ff8f8f" opacity=".5" /><ellipse cx="34" cy="-90" rx="9" ry="5.5" fill="#ff8f8f" opacity=".5" />
      {#if closed}
        <g fill="none" stroke="#2b1b34" stroke-width="4" stroke-linecap="round">
          {#if act === 'sleep'}<path d="M-29 -104 Q-20 -97 -11 -104" /><path d="M11 -104 Q20 -97 29 -104" />{:else}<path d="M-29 -100 Q-20 -112 -11 -100" /><path d="M11 -100 Q20 -112 29 -100" />{/if}
        </g>
      {:else}
        <g class="eyes">
          {#each [-20, 20] as x (x)}
            <ellipse cx={x} cy="-104" rx={wide ? 9.5 : 8.5} ry={wide ? 12.5 : 11} fill="#2b1b34" />
            <g class="gaze"><ellipse cx={x} cy="-100" rx="5" ry="5.5" fill={look.eyes} /><circle cx={x + 3} cy="-109" r="3.6" fill="#fff" /><circle cx={x - 3.4} cy="-99" r="1.8" fill="#fff" /></g>
          {/each}
        </g>
      {/if}
      <g class="brows" fill="none" stroke="#2b1b34" stroke-width="3.4" stroke-linecap="round">
        {#if act === 'spooky' || act === 'fight'}<path d="M-30 -124 L-13 -118" /><path d="M30 -124 L13 -118" />{:else if act === 'whisper' || act === 'sad'}<path d="M-29 -119 L-14 -125" /><path d="M29 -119 L14 -125" />{:else}<path d="M-28 -121 Q-20 -127 -12 -122" /><path d="M12 -122 Q20 -127 28 -121" />{/if}
      </g>
      <g class="mouth">
        {#if talking || wide}
          <path d="M-10 -87 Q0 -91 10 -87 Q9 -73 0 -73 Q-9 -73 -10 -87Z" fill="#7c2440" stroke="#2b1b34" stroke-width="2.6" stroke-linejoin="round" /><path d="M-5 -77 Q0 -81 5 -77 Q3 -74 0 -74 Q-3 -74 -5 -77Z" fill="#ff8f8f" />
        {:else if act === 'sleep'}<circle cy="-83" r="3.6" fill="#7c2440" />
        {:else if act === 'sad'}<path d="M-7 -80 Q0 -87 7 -80" fill="none" stroke="#2b1b34" stroke-width="3" stroke-linecap="round" />
        {:else}<path d="M-9 -86 Q0 -77 9 -86" fill="none" stroke="#2b1b34" stroke-width="3" stroke-linecap="round" />{/if}
        {#if look.beard}<path d="M-26 -88 C-24 -54 24 -54 26 -88 C16 -78 8 -90 0 -90 C-8 -90 -16 -78 -26 -88Z" fill={look.beard} stroke="#2b1b34" stroke-width="3" stroke-linejoin="round" />{/if}
      </g>
      {#if look.hair !== 'none' && look.style !== 'bald'}
        <path d="M-54 -108 C-60 -150 -32 -166 2 -165 C36 -165 60 -148 54 -108 C50 -120 46 -130 36 -138 C30 -128 14 -126 2 -140 C-6 -126 -26 -122 -36 -136 C-46 -128 -50 -120 -54 -108Z" fill={look.hair} stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
      {/if}
      {#if look.shades}<path d="M-34 -110 H-6 V-104 C-6 -94 -32 -94 -34 -104Z M34 -110 H6 V-104 C6 -94 32 -94 34 -104Z M-6 -107 H6" fill="#2b1b34" stroke="#2b1b34" stroke-width="3" /><path d="M-28 -106 L-20 -106 M12 -106 L20 -106" stroke="#fff" stroke-width="2.4" stroke-linecap="round" />{/if}
      <g transform="translate(0 -112)"><Hat name={act === 'sleep' ? 'nightcap' : look.hat} /></g>
    </g>
    <!-- The arms are over the head, so that a hand can come up to the mouth. -->
    <g class="arm hold" style:transform-origin="26px -58px">
      {#if look.hold && act !== 'sleep'}<g transform="translate(42 -34)"><g class="held"><Held name={look.hold} /></g></g>{/if}
      <path d="M26 -58 Q42 -52 42 -36" fill="none" stroke="#2b1b34" stroke-width="17" stroke-linecap="round" /><path d="M26 -58 Q42 -52 42 -40" fill="none" stroke={look.sleeve ?? look.coat} stroke-width="10.5" stroke-linecap="round" />
      <circle cx="42" cy="-33" r="7.5" fill={look.skin} stroke="#2b1b34" stroke-width="3" />
    </g>
    <g class="arm free" style:transform-origin="-26px -58px">
      <path d="M-26 -58 L4 -50" stroke="#2b1b34" stroke-width="17" stroke-linecap="round" /><path d="M-26 -58 L0 -51" stroke={look.sleeve ?? look.coat} stroke-width="10.5" stroke-linecap="round" />
      <circle cx="8" cy="-49" r="7.5" fill={look.skin} stroke="#2b1b34" stroke-width="3" />
    </g>
  </g>
</svg>
