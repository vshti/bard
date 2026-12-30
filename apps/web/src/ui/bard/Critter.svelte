<script lang="ts">
  // Bard mode: every small animal, ghost and machine. Stands at 0,0; about 85 high without a hat.
  import Hat from './Hat.svelte';
  import Held from './Held.svelte';
  import type { Kind } from './worlds';

  type Mood = 'calm' | 'listen' | 'doze' | 'cheer' | 'gasp';
  let {
    kind,
    hat = '',
    hold = '',
    mood = 'calm',
    walking = false,
    talking = false,
    size = 54,
    flip = false,
  }: { kind: Kind; hat?: string; hold?: string; mood?: Mood; walking?: boolean; talking?: boolean; size?: number; flip?: boolean } = $props();

  const COLOURS: Record<Kind, [string, string, string]> = {
    fox: ['#f0883e', '#fff3da', '#7a3b22'], cat: ['#8d8aa8', '#e9e6f5', '#5c5875'], black: ['#4a4460', '#7c7596', '#2f2a42'], mouse: ['#c9b8a8', '#f7ece0', '#ff9fae'],
    owl: ['#a87b52', '#f2dcb8', '#ffb545'], dragon: ['#6cbf6b', '#e2f2a8', '#ffb545'], frog: ['#8bcf5a', '#eaf7b9', '#5a9a3a'], ghost: ['#e8ecff', '#ffffff', '#b8c2f0'],
    robot: ['#9fb4c9', '#dce8f2', '#ff5fa2'], alien: ['#a98bff', '#d9ccff', '#7df9ff'], octopus: ['#ff7f8a', '#ffc2b8', '#d9485f'], pigeon: ['#8fa3c4', '#dfe6f2', '#ff9b3d'],
    bat: ['#6b5a94', '#b6a4dd', '#4b3a78'], pumpkin: ['#ff9b3d', '#ffc46b', '#5a9a3a'], bear: ['#a9754c', '#e8c9a0', '#7a5233'], rabbit: ['#f4ead9', '#ffffff', '#ffb3bd'],
    whale: ['#7fa0c9', '#e6eef8', '#5b7ba8'], skeleton: ['#f3efe2', '#ffffff', '#c9c2ae'], hedgehog: ['#e3c29a', '#f7e8cf', '#8a5f42'], pig: ['#ffb3bd', '#ffd9de', '#f0808f'],
  };
  const c = $derived(COLOURS[kind]);
  const beak = $derived(kind === 'owl' || kind === 'pigeon');
  const eyeY = $derived(kind === 'frog' ? -76 : -55);
  const ghostly = $derived(kind === 'ghost');
</script>

<svg
  class={['critter', `mood-${mood}`, walking && 'walking', talking && 'talking', ghostly && 'floats']}
  viewBox="-52 -120 104 126"
  width={size * (104 / 126) * 1.3}
  height={size * 1.3}
  style:--c1="#d9485f"
  style:--c2="#ffd06b"
  style:transform={flip ? 'scaleX(-1)' : undefined}
  aria-hidden="true"
>
  <g class="whole" stroke="#2b1b34" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
    {#if kind === 'fox'}<path class="tail" d="M16 -10 C44 -4 50 -34 36 -46 C34 -34 24 -30 14 -24Z" fill={c[0]} /><path class="tail" d="M36 -46 C42 -40 43 -32 40 -26 C36 -30 34 -36 36 -46Z" fill={c[1]} stroke="none" />
    {:else if kind === 'cat' || kind === 'black'}<path class="tail" d="M18 -8 C42 -4 40 -30 34 -40" fill="none" stroke-width="10" /><path class="tail" d="M18 -8 C42 -4 40 -30 34 -40" fill="none" stroke={c[0]} stroke-width="5" />
    {:else if kind === 'mouse'}<path class="tail" d="M16 -6 C40 0 34 -20 46 -20" fill="none" stroke={c[2]} stroke-width="4" />
    {:else if kind === 'dragon'}<path class="tail" d="M14 -4 C36 2 44 -14 48 -22 L40 -20 C34 -14 24 -20 16 -20Z" fill={c[0]} /><path class="wing" d="M16 -34 C30 -54 46 -50 50 -44 C42 -42 42 -36 36 -34 C32 -36 26 -30 20 -26Z" fill={c[2]} /><path class="wing l" d="M-16 -34 C-30 -54 -46 -50 -50 -44 C-42 -42 -42 -36 -36 -34 C-32 -36 -26 -30 -20 -26Z" fill={c[2]} />
    {:else if kind === 'bat'}<path class="wing" d="M14 -34 C28 -60 50 -48 50 -30 C42 -34 38 -28 34 -22 C28 -28 22 -22 16 -18Z" fill={c[2]} /><path class="wing l" d="M-14 -34 C-28 -60 -50 -48 -50 -30 C-42 -34 -38 -28 -34 -22 C-28 -28 -22 -22 -16 -18Z" fill={c[2]} />
    {:else if kind === 'hedgehog'}<path d="M-34 -30 L-46 -36 L-37 -44 L-46 -56 L-34 -60 L-36 -74 L-24 -74 L-20 -88 L-8 -82 L0 -94 L8 -82 L20 -88 L24 -74 L36 -74 L34 -60 L46 -56 L37 -44 L46 -36 L34 -30 L30 -8 H-30Z" fill={c[2]} />
    {:else if kind === 'whale'}<path class="tail" d="M18 -12 C34 -10 36 -24 34 -32 C42 -34 48 -40 50 -46 C44 -46 38 -44 34 -40 C30 -46 24 -48 18 -48 C20 -40 24 -36 28 -32 C28 -26 24 -24 16 -26Z" fill={c[0]} />
    {/if}

    {#if kind === 'ghost'}
      <path class="hem" d="M-32 -52 C-32 -92 32 -92 32 -52 L34 -6 C28 2 22 -8 16 -4 C10 2 6 -6 0 -4 C-6 -2 -10 -8 -16 -4 C-22 2 -28 -4 -34 -6Z" fill={c[0]} opacity=".92" />
    {:else if kind === 'octopus'}
      <g class="leg"><path d="M-24 -22 C-40 -18 -34 0 -26 -2 M-8 -16 C-16 -8 -12 2 -6 0" fill="none" stroke-width="12" /><path d="M-24 -22 C-40 -18 -34 0 -26 -2 M-8 -16 C-16 -8 -12 2 -6 0" fill="none" stroke={c[0]} stroke-width="6.5" /></g>
      <g class="leg two"><path d="M24 -22 C40 -18 34 0 26 -2 M8 -16 C16 -8 12 2 6 0" fill="none" stroke-width="12" /><path d="M24 -22 C40 -18 34 0 26 -2 M8 -16 C16 -8 12 2 6 0" fill="none" stroke={c[0]} stroke-width="6.5" /></g>
    {:else}
      <ellipse class="leg" cx="-11" cy="-4" rx="9" ry="6" fill={kind === 'robot' ? '#5f7388' : beak ? c[2] : c[0]} /><ellipse class="leg two" cx="11" cy="-4" rx="9" ry="6" fill={kind === 'robot' ? '#5f7388' : beak ? c[2] : c[0]} />
      {#if kind === 'robot'}<rect x="-20" y="-36" width="40" height="32" rx="8" fill={c[0]} /><circle class="blink-light" cy="-20" r="5" fill={c[2]} stroke-width="2" />
      {:else if kind === 'skeleton'}<path d="M0 -36 V-10 M-13 -28 H13 M-11 -20 H11 M-9 -12 H9" stroke-width="8" /><path d="M0 -36 V-10 M-13 -28 H13 M-11 -20 H11 M-9 -12 H9" stroke={c[0]} stroke-width="3.6" />
      {:else}<path d="M-20 -36 C-28 -20 -24 -4 0 -4 C24 -4 28 -20 20 -36Z" fill={c[0]} /><ellipse cy="-17" rx="13" ry="11" fill={c[1]} stroke="none" />{/if}
      {#if kind === 'pigeon' || kind === 'owl'}<path class="wing l" d="M-20 -34 C-32 -24 -30 -12 -20 -8 C-16 -16 -16 -26 -20 -34Z" fill={c[0]} /><path class="wing" d="M20 -34 C32 -24 30 -12 20 -8 C16 -16 16 -26 20 -34Z" fill={c[0]} />
      {:else}<circle class="paw l" cx="-20" cy="-24" r="6" fill={c[0]} /><circle class="paw" cx="20" cy="-24" r="6" fill={c[0]} />{/if}
    {/if}

    <g class="head">
      {#if kind === 'fox'}<path class="ear" d="M-29 -62 L-32 -94 L-8 -78Z" fill={c[0]} /><path class="ear" d="M29 -62 L32 -94 L8 -78Z" fill={c[0]} /><path d="M-26 -72 L-28 -86 L-16 -78Z M26 -72 L28 -86 L16 -78Z" fill={c[2]} stroke="none" />
      {:else if kind === 'cat' || kind === 'black'}<path class="ear" d="M-30 -62 L-30 -90 L-10 -78Z" fill={c[0]} /><path class="ear" d="M30 -62 L30 -90 L10 -78Z" fill={c[0]} />
      {:else if kind === 'mouse'}<circle class="ear" cx="-27" cy="-76" r="15" fill={c[0]} /><circle class="ear" cx="27" cy="-76" r="15" fill={c[0]} /><circle cx="-27" cy="-76" r="8" fill={c[2]} stroke="none" /><circle cx="27" cy="-76" r="8" fill={c[2]} stroke="none" />
      {:else if kind === 'bear' || kind === 'pig'}<circle class="ear" cx="-23" cy="-76" r="10" fill={c[0]} /><circle class="ear" cx="23" cy="-76" r="10" fill={c[0]} />
      {:else if kind === 'rabbit'}<path class="ear" d="M-14 -72 C-30 -118 -4 -120 -6 -76Z" fill={c[0]} /><path class="ear" d="M14 -72 C30 -118 4 -120 6 -76Z" fill={c[0]} /><path d="M-13 -80 C-18 -104 -10 -104 -10 -80Z M13 -80 C18 -104 10 -104 10 -80Z" fill={c[2]} stroke="none" />
      {:else if kind === 'dragon'}<path d="M-16 -74 L-22 -94 L-6 -79Z M16 -74 L22 -94 L6 -79Z" fill={c[2]} />
      {:else if kind === 'bat'}<path class="ear" d="M-28 -64 L-34 -96 L-8 -78Z M28 -64 L34 -96 L8 -78Z" fill={c[0]} />
      {:else if kind === 'frog'}<circle cx="-18" cy="-76" r="12" fill={c[0]} /><circle cx="18" cy="-76" r="12" fill={c[0]} />
      {:else if kind === 'alien'}<path class="ear" d="M-14 -76 C-18 -92 -26 -94 -28 -98 M14 -76 C18 -92 26 -94 28 -98" fill="none" stroke-width="4" /><circle class="blink-light" cx="-28" cy="-100" r="6" fill={c[2]} /><circle class="blink-light" cx="28" cy="-100" r="6" fill={c[2]} />
      {:else if kind === 'robot'}<path d="M0 -78 V-92" stroke-width="4" /><circle class="blink-light" cy="-96" r="6" fill={c[2]} />
      {:else if kind === 'pumpkin'}<path d="M-3 -78 C-4 -90 4 -94 10 -92 C6 -88 6 -82 5 -78Z" fill={c[2]} />
      {:else if kind === 'whale'}<path class="spout" d="M0 -82 C0 -94 -12 -98 -14 -90 M0 -82 C0 -94 12 -98 14 -90" fill="none" stroke="#bfe9ff" stroke-width="4" />{/if}

      {#if kind === 'robot'}<rect x="-32" y="-78" width="64" height="48" rx="13" fill={c[0]} /><rect x="-25" y="-68" width="50" height="28" rx="9" fill="#25324a" />
      {:else if kind !== 'ghost'}<ellipse cy="-54" rx={kind === 'whale' || kind === 'pumpkin' ? 36 : 33} ry={kind === 'octopus' ? 32 : 27} fill={c[0]} />{/if}
      {#if kind === 'fox'}<path d="M-31 -52 C-22 -54 -10 -46 0 -40 C10 -46 22 -54 31 -52 C30 -34 14 -28 0 -28 C-14 -28 -30 -34 -31 -52Z" fill={c[1]} stroke="none" />
      {:else if kind === 'owl'}<circle cx="-14" cy="-56" r="15" fill={c[1]} stroke-width="2.4" /><circle cx="14" cy="-56" r="15" fill={c[1]} stroke-width="2.4" />
      {:else if kind === 'pumpkin'}<path d="M-14 -80 C-22 -68 -22 -40 -14 -29 M14 -80 C22 -68 22 -40 14 -29" fill="none" stroke="#d9762a" />
      {:else if kind === 'bear' || kind === 'cat' || kind === 'black' || kind === 'dragon' || kind === 'hedgehog' || kind === 'whale'}<ellipse cy="-43" rx="16" ry="11" fill={c[1]} stroke="none" />{/if}

      {#if mood === 'doze' || mood === 'cheer'}
        <g fill="none" stroke={kind === 'robot' ? '#7df9ff' : '#2b1b34'} stroke-width="3.4">{#if mood === 'doze'}<path d="M-19 -55 Q-13 -50 -7 -55 M7 -55 Q13 -50 19 -55" />{:else}<path d="M-19 -52 Q-13 -60 -7 -52 M7 -52 Q13 -60 19 -52" />{/if}</g>
      {:else}
        <g class="eyes" stroke="none">
          {#each [-13, 13] as x (x)}
            {#if kind === 'skeleton'}<circle cx={x} cy={eyeY} r="8" fill="#2b1b34" /><circle class="gaze" cx={x} cy={eyeY} r="3" fill="#ffd06b" />
            {:else}<ellipse cx={kind === 'frog' ? x * 1.4 : x} cy={eyeY} rx={mood === 'gasp' ? 7 : 5.6} ry={mood === 'gasp' ? 8.4 : 7} fill={kind === 'robot' ? '#7df9ff' : '#2b1b34'} /><circle class="gaze" cx={(kind === 'frog' ? x * 1.4 : x) + 2} cy={eyeY - 2.6} r="2.4" fill="#fff" />{/if}
          {/each}
        </g>
      {/if}
      {#if beak}<path class="mouth" d="M-6 -48 H6 L0 -38Z" fill={c[2]} stroke-width="2.4" />
      {:else}
        {#if kind === 'pig'}<ellipse cy="-46" rx="9" ry="6.5" fill={c[2]} stroke-width="2.4" /><path d="M-3 -47 V-45 M3 -47 V-45" stroke-width="2.4" />
        {:else if !['ghost', 'robot', 'alien', 'octopus', 'frog', 'pumpkin', 'whale', 'skeleton', 'dragon'].includes(kind)}<ellipse cy="-48" rx="3.6" ry="2.6" fill={kind === 'mouse' || kind === 'rabbit' ? c[2] : '#2b1b34'} stroke="none" />{/if}
        {#if talking || mood === 'gasp' || mood === 'cheer'}<ellipse class="mouth" cy={kind === 'pig' ? -36 : -40} rx="5" ry="4.6" fill="#7c2440" stroke-width="2" />
        {:else}<path class="mouth" d={kind === 'frog' ? 'M-16 -48 Q0 -34 16 -48' : kind === 'pig' ? 'M-4 -37 Q0 -34 4 -37' : 'M-5 -43 Q0 -38 5 -43'} fill="none" stroke={kind === 'robot' ? '#7df9ff' : '#2b1b34'} stroke-width="2.4" />{/if}
      {/if}
      <ellipse cx="-23" cy="-45" rx="5" ry="3" fill="#ff8f8f" opacity=".6" stroke="none" /><ellipse cx="23" cy="-45" rx="5" ry="3" fill="#ff8f8f" opacity=".6" stroke="none" />
      {#if hat}<g transform={`translate(0 ${kind === 'frog' ? -66 : -54}) scale(.6)`}><Hat name={hat} /></g>{/if}
    </g>
    {#if hold}<g transform={hold === 'books' ? 'translate(0 -10)' : 'translate(24 -24) scale(.72)'}><g class="held"><Held name={hold} /></g></g>{/if}
  </g>
</svg>
