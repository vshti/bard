<script lang="ts">
  // Bard mode: one world's piece of the street, 1200 wide. Some of its houses are books that stand on the shelf.
  import type { World } from './worlds';
  let { world }: { world: World } = $props();
  const w = $derived(world);
  /** Lit windows blink now and then, each in its own time. */
  const lights = (rows: Array<[number, number, number, number]>) => rows.map(([x, y, a, b], i) => ({ x, y, a, b, d: ((i * 37) % 11) - 11 }));
</script>

{#snippet windows(rows: Array<[number, number, number, number]>)}
  {#each lights(rows) as l, i (i)}<rect class="window" x={l.x} y={l.y} width={l.a} height={l.b} rx="1.5" fill={w.lit} style:animation-delay={`${l.d}s`} />{/each}
{/snippet}
<!-- A book for a house: bands on its spine, a door, and somebody at home. -->
{#snippet book(x: number, wide: number, high: number, tone: string)}
  <g transform={`translate(${x} ${240 - high})`}>
    <rect width={wide} height={high} rx="5" fill={tone} /><rect y="12" width={wide} height="4" fill={w.accent} opacity=".6" /><rect y={high * 0.42} width={wide} height="3" fill={w.accent} opacity=".45" />
    <path d={`M${wide / 2 - 8} ${high} V${high - 20} C${wide / 2 - 8} ${high - 32} ${wide / 2 + 8} ${high - 32} ${wide / 2 + 8} ${high - 20} V${high}Z`} fill={w.night} opacity=".7" />
    {@render windows([[wide / 2 - 5, high * 0.42 - 20, 10, 12]])}
  </g>
{/snippet}

<svg class="district" viewBox="0 0 1200 240" width="1200" height="240" aria-hidden="true">
  {#if w.id === 'ancient'}
    <g fill={w.far}><path d="M40 240 L190 84 L340 240Z M250 240 L350 136 L450 240Z" /><path d="M820 240 C880 150 1040 130 1200 240Z" /></g>
    <g fill={w.near}>
      <path d="M470 240 V226 H480 V140 H474 V128 L590 88 L706 128 V140 H700 V226 H710 V240Z" />
      <path d="M850 240 L856 110 L866 96 L876 110 L882 240Z" /><path d="M930 240 V170 H940 V158 H1080 V170 H1090 V240Z" />
      <path d="M30 240 C32 200 28 180 36 160 C20 150 12 160 4 168 C10 146 26 142 38 150 C36 134 50 130 62 138 C50 140 46 146 44 152 C58 150 66 160 66 172 C58 162 50 158 44 160 C40 186 42 214 44 240Z" />
      <path d="M1112 240 V214 H1118 V178 C1108 172 1110 154 1122 146 L1126 134 L1134 146 C1150 152 1150 168 1142 178 H1172 C1184 184 1184 200 1180 214 H1186 V240 H1168 V222 H1130 V240Z" />
    </g>
    <g fill={w.night} opacity=".55">{#each [494, 526, 558, 590, 622, 654] as x (x)}<rect {x} y="146" width="20" height="80" rx="2" />{/each}<path d="M960 240 V200 C960 184 990 184 990 200 V240Z M1030 240 V200 C1030 184 1060 184 1060 200 V240Z" /></g>
    {@render windows([[862, 124, 8, 12], [1000, 176, 12, 12], [1138, 188, 8, 8], [582, 108, 16, 10]])}
    {@render book(740, 44, 104, w.far)}{@render book(786, 36, 128, w.near)}
  {:else if w.id === 'fantasy'}
    <g fill={w.far}><path d="M0 240 L120 120 L210 190 L320 90 L470 240Z M700 240 L840 110 L960 180 L1060 120 L1200 240Z" /></g>
    <g fill={w.near}>
      <path d="M380 240 V130 H370 V112 H380 V120 H390 V112 H400 V120 H410 V130 H430 V84 H420 V64 H430 V72 H440 V64 H450 V28 L470 0 L490 28 V64 H500 V72 H510 V64 H520 V84 H510 V130 H530 V120 H540 V112 H550 V120 H560 V112 H570 V130 H560 V240Z" />
      <path d="M100 240 V176 C60 170 66 130 150 116 C234 130 240 170 200 176 V240Z" /><path d="M640 240 V180 L620 180 L676 128 L732 180 H712 V240Z" /><path d="M1000 240 C980 200 984 170 1000 160 C980 150 990 116 1020 120 C1030 96 1076 100 1078 124 C1106 124 1108 158 1086 164 C1096 176 1090 210 1080 240Z" />
      <path d="M880 240 V150 H872 V138 H880 V120 L898 96 L916 120 V138 H924 V150 H916 V240Z" />
    </g>
    <path d="M470 0 V-14 L492 -7 L470 0" fill={w.accent} class="flag" />
    <path d="M450 240 V206 C450 184 490 184 490 206 V240Z M138 240 V212 C138 200 162 200 162 212 V240Z M1030 240 V212 C1030 198 1054 198 1054 212 V240Z" fill={w.night} opacity=".6" />
    {@render windows([[464, 44, 12, 18], [396, 150, 9, 14], [534, 150, 9, 14], [464, 104, 12, 16], [112, 188, 14, 14], [174, 188, 14, 14], [668, 192, 16, 16], [893, 156, 10, 14], [1016, 176, 12, 12], [1056, 184, 12, 12]])}
    {@render book(250, 40, 122, w.near)}{@render book(292, 52, 96, w.far)}{@render book(770, 46, 110, w.near)}
  {:else if w.id === 'sea'}
    <g fill={w.far}><path d="M0 240 V212 C60 190 160 190 240 212 S420 226 500 208 S700 190 800 212 S1000 226 1200 204 V240Z" /><path d="M930 212 C960 130 1060 110 1140 206Z" /></g>
    <g fill={w.near}>
      <path d="M96 240 L108 92 H144 L156 240Z M100 92 V80 H152 V92Z M110 80 V56 H142 V80Z M104 56 L126 36 L148 56Z" />
      <g class="rocks"><path d="M390 196 H640 C630 232 604 240 580 240 H440 C412 236 398 220 390 196Z" /><path d="M448 196 V62 H454 V196Z M530 196 V34 H537 V196Z M604 196 V84 H609 V196Z M640 196 L690 168 L640 186Z" /></g>
      <path d="M760 240 V178 L800 146 L840 178 V240Z M850 240 V196 L884 168 L918 196 V240Z" />
    </g>
    <g class="rocks" fill={w.accent} opacity=".32"><path d="M456 72 C500 90 500 120 456 134Z M540 44 C600 68 602 116 540 138Z M540 144 C588 156 588 178 540 188Z M446 72 C410 90 410 120 446 134Z M528 44 C480 68 480 116 528 138Z M612 92 C644 106 644 134 612 144Z" /></g>
    <path class="beam" d="M142 66 L420 10 V120Z" fill={w.lit} opacity=".16" />
    {@render windows([[116, 60, 20, 16], [120, 120, 12, 14], [122, 160, 12, 14], [430, 206, 10, 10], [470, 206, 10, 10], [510, 206, 10, 10], [550, 206, 10, 10], [590, 206, 10, 10], [790, 190, 18, 18], [876, 204, 16, 14]])}
    {@render book(206, 42, 98, w.near)}{@render book(250, 34, 124, w.far)}{@render book(990, 50, 108, w.near)}
  {:else if w.id === 'gaslight'}
    <g fill={w.far}><path d="M0 240 V150 H40 V128 H56 V150 H110 V130 H170 V110 H184 V130 H240 V160 H320 V240Z M640 240 V150 L700 110 L760 150 V240Z M760 240 V168 H880 V146 H894 V168 H960 V240Z" /></g>
    <g fill={w.near}>
      <path d="M340 240 V100 H332 V86 H340 V70 L374 14 L408 70 V86 H416 V100 H408 V240Z" /><path d="M440 240 V160 L480 128 L520 160 V240Z M520 240 V146 L566 110 L612 146 V240Z M588 128 V104 H602 V140Z" />
      <path d="M980 240 C980 150 1160 150 1160 240Z" /><path d="M90 240 V170 L130 136 L170 170 V240Z M146 154 V126 H160 V166Z" />
    </g>
    <circle cx="374" cy="106" r="22" fill={w.lit} opacity=".9" /><path class="hand" d="M374 106 V90" stroke={w.night} stroke-width="3" stroke-linecap="round" /><path d="M374 106 L384 112" stroke={w.night} stroke-width="3" stroke-linecap="round" />
    <path d="M1000 240 C1000 172 1140 172 1140 240 M1040 240 V184 M1070 240 V176 M1100 240 V184 M990 214 H1150" stroke={w.lit} stroke-width="2" fill="none" opacity=".5" />
    {#each [270, 640, 910] as x (x)}<path d={`M${x} 240 V176`} stroke={w.near} stroke-width="5" /><path d={`M${x - 8} 176 L${x - 6} 158 H${x + 6} L${x + 8} 176Z`} fill={w.lit} /><circle class="window" cx={x} cy="166" r="24" fill={w.lit} opacity=".16" />{/each}
    {@render windows([[458, 172, 12, 16], [486, 172, 12, 16], [540, 164, 14, 18], [574, 164, 14, 18], [540, 200, 14, 18], [110, 184, 12, 16], [138, 184, 12, 16], [682, 166, 14, 16], [716, 166, 14, 16], [366, 150, 14, 20]])}
    {@render book(780, 40, 120, w.near)}{@render book(822, 48, 96, w.near)}{@render book(196, 36, 112, w.near)}
  {:else if w.id === 'haunted'}
    <g fill={w.far}><path d="M0 240 C120 150 300 160 420 240Z M640 240 C760 140 1000 150 1200 240Z" /></g>
    <g fill={w.near}>
      <path d="M430 240 V150 H418 L452 96 V60 L478 18 L504 60 V96 H560 V72 L590 34 L620 72 V150 L640 150 V240Z" />
      <path d="M110 240 C120 200 104 180 76 160 C92 164 104 170 112 178 C110 150 96 134 90 116 C106 128 118 144 124 164 C130 146 146 134 164 126 C148 146 138 164 136 182 C148 172 164 168 180 170 C152 184 140 204 144 240Z" />
      <path d="M880 240 C888 206 870 190 850 176 C868 178 880 186 886 194 C884 166 896 150 912 138 C902 160 900 180 902 198 C914 184 930 180 946 182 C924 196 912 212 914 240Z" />
      {#each [230, 280, 330, 720, 770, 980, 1050] as x, i (x)}<path d={`M${x} 240 V${212 - (i % 3) * 7} C${x} ${190 - (i % 3) * 7} ${x + 28} ${190 - (i % 3) * 7} ${x + 28} ${212 - (i % 3) * 7} V240Z`} />{/each}
    </g>
    <path d="M518 240 V208 C518 190 550 190 550 208 V240Z" fill={w.night} opacity=".7" />
    {@render windows([[470, 64, 16, 22], [582, 80, 16, 20], [456, 166, 16, 22], [596, 166, 16, 22], [526, 118, 16, 20]])}
    {@render book(1090, 44, 118, w.near)}{@render book(1136, 38, 96, w.far)}{@render book(660, 42, 104, w.far)}
  {:else if w.id === 'noir'}
    <g fill={w.far}><path d="M0 240 V90 H70 V40 H130 V120 H190 V70 H260 V240Z M330 240 V60 H410 V20 H420 V60 H440 V240Z M560 240 V96 H640 V50 H720 V240Z M820 240 V80 H900 V120 H960 V30 H1030 V240Z M1100 240 V100 H1200 V240Z" /></g>
    <g fill={w.near}>
      <path d="M20 240 V150 H120 V240Z M150 240 V120 H250 V240Z M280 240 V160 H420 V240Z M470 240 V104 H560 V240Z M600 240 V150 H740 V240Z M790 240 V130 H880 V240Z M930 240 V164 H1060 V240Z" />
      <path d="M176 120 V104 L172 104 V78 L196 62 L220 78 V104 H216 V120 H210 V104 H182 V120Z" /><path d="M1110 240 V136 H1190 V240Z M1140 136 V96 H1144 V136Z" />
    </g>
    <g class="neon" fill="none" stroke={w.accent} stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><rect x="300" y="170" width="100" height="28" rx="6" /><path d="M314 190 V178 L324 190 V178 M334 178 H342 M334 184 H341 M334 178 V190 H342 M352 178 V190 M364 178 V190 M364 178 C376 178 376 190 364 190 M384 178 V190" /></g>
    {@render windows([[34, 164, 12, 14], [60, 164, 12, 14], [86, 190, 12, 14], [166, 136, 12, 14], [196, 136, 12, 14], [222, 166, 12, 14], [166, 196, 12, 14], [486, 120, 12, 16], [514, 120, 12, 16], [486, 156, 12, 16], [530, 190, 12, 16], [620, 166, 14, 14], [660, 166, 14, 14], [700, 196, 14, 14], [806, 146, 12, 14], [846, 176, 12, 14], [950, 180, 14, 14], [1010, 180, 14, 14], [1126, 152, 12, 14], [1160, 186, 12, 14], [88, 56, 8, 10], [984, 50, 8, 10], [660, 70, 8, 10], [360, 80, 8, 10]])}
    {@render book(748, 38, 118, w.far)}{@render book(436, 32, 132, w.near)}{@render book(1066, 40, 104, w.near)}
  {:else if w.id === 'today'}
    <g fill={w.far}><path d="M0 240 V140 H90 V110 H180 V240Z M420 240 V96 H520 V240Z M700 240 V130 H800 V84 H890 V240Z M1080 240 V120 H1200 V240Z" /></g>
    <g fill={w.near}>
      <path d="M30 240 V160 H160 V240Z M190 240 V130 H290 V240Z M320 240 V170 H440 V240Z M560 240 V146 L620 106 L680 146 V240Z M900 240 V150 H1040 V240Z" />
      <path d="M780 240 V196 C750 196 748 160 776 156 C776 128 820 128 822 154 C850 156 850 194 820 196 V240Z" />
    </g>
    <path d="M22 160 H168 L160 184 H30Z M312 170 H448 L440 194 H320Z" fill={w.accent} opacity=".55" /><path d="M46 160 L42 184 H58 L60 160Z M88 160 V184 H104 V160Z M130 160 L134 184 H150 L146 160Z M340 170 L336 194 H354 L356 170Z M386 170 V194 H402 V170Z" fill={w.near} opacity=".7" />
    <g stroke={w.near} stroke-width="4" fill="none"><path d="M480 240 V120 M462 134 H498 M1066 240 V120 M1048 134 H1084" /><path d="M462 134 Q770 190 1048 134 M498 134 Q780 176 1084 134" stroke-width="1.6" /></g>
    {#each [600, 612, 626, 850, 864] as x, i (x)}<path d={`M${x} ${152 + (i % 2)} q4 -9 9 -2 l4 2 l-5 2Z`} fill={w.near} />{/each}
    {@render windows([[44, 194, 40, 30], [100, 194, 24, 30], [206, 146, 16, 18], [238, 146, 16, 18], [206, 184, 16, 18], [262, 184, 16, 18], [334, 202, 50, 26], [588, 160, 18, 18], [634, 160, 18, 18], [612, 200, 18, 40], [918, 166, 18, 16], [954, 166, 18, 16], [990, 166, 18, 16], [936, 200, 18, 16], [1000, 200, 18, 16], [440, 112, 10, 12], [480, 150, 10, 12], [820, 100, 10, 12], [850, 124, 10, 12], [1120, 140, 10, 12]])}
    {@render book(690, 42, 112, w.near)}{@render book(1096, 46, 100, w.near)}{@render book(1144, 34, 128, w.near)}
  {:else}
    <g fill={w.far}><path d="M60 240 V70 C60 40 110 40 110 70 V240Z M300 240 L330 30 L360 240Z M640 240 V90 L700 60 V240Z M860 240 C860 150 1100 150 1100 240Z" /></g>
    <g fill={w.near}>
      <path d="M130 240 V140 C130 90 230 90 230 140 V240Z M400 240 V120 H380 V104 H400 V80 C400 60 460 60 460 80 V104 H480 V120 H460 V240Z M520 240 V150 L600 120 V240Z M760 240 V96 L790 60 L820 96 V240Z" />
      <path d="M900 240 L914 196 H926 C910 150 914 110 940 76 C966 110 970 150 954 196 H966 L980 240Z" /><path d="M1010 240 C1010 180 1130 180 1130 240Z" />
      <ellipse cx="430" cy="112" rx="66" ry="10" />
    </g>
    <g stroke={w.lit} stroke-width="2.4" fill="none" opacity=".7"><path class="neon" d="M136 160 H224 M136 186 H224 M764 120 H816 M764 150 H816 M524 166 L596 138" /><path d="M1024 226 C1030 196 1110 196 1116 226" /></g>
    <g class="ring-far"><circle cx="1010" cy="44" r="26" fill={w.accent} opacity=".5" /><ellipse cx="1010" cy="44" rx="46" ry="9" fill="none" stroke={w.lit} stroke-width="3" opacity=".6" transform="rotate(-16 1010 44)" /></g>
    <circle cx="940" cy="128" r="9" fill={w.lit} />
    {@render windows([[160, 120, 12, 12], [188, 120, 12, 12], [416, 86, 8, 8], [430, 86, 8, 8], [444, 86, 8, 8], [420, 140, 20, 8], [420, 160, 20, 8], [420, 180, 20, 8], [540, 180, 12, 20], [570, 180, 12, 20], [780, 170, 20, 10], [780, 196, 20, 10], [80, 80, 10, 40], [662, 110, 14, 6], [662, 128, 14, 6], [662, 146, 14, 6]])}
    {@render book(250, 40, 120, w.near)}{@render book(706, 44, 98, w.near)}{@render book(1146, 40, 116, w.near)}
  {/if}
  <rect y="236" width="1200" height="4" fill={w.near} />
</svg>

<style>
  .district { display: block; flex: none; overflow: visible; }
  .window { animation: blink 13s steps(1) infinite; }
  .neon { animation: flicker 5s steps(1) infinite; }
  .flag { transform-box: fill-box; transform-origin: 0 50%; animation: wave 1s ease-in-out infinite alternate; }
  .rocks { transform-box: fill-box; transform-origin: 50% 100%; animation: rock 5s ease-in-out infinite alternate; }
  .beam { transform-origin: 126px 66px; animation: turn 9s ease-in-out infinite alternate; }
  .hand { transform-origin: 374px 106px; animation: hand 60s linear infinite; }
  @keyframes blink { 0%, 100% { opacity: 0.95; } 70% { opacity: 0.18; } 82% { opacity: 0.95; } }
  @keyframes flicker { 0%, 100% { opacity: 0.95; } 42% { opacity: 0.3; } 44% { opacity: 0.95; } 47% { opacity: 0.4; } 49% { opacity: 0.95; } }
  @keyframes wave { to { transform: skewY(9deg) scaleX(0.88); } }
  @keyframes rock { from { transform: rotate(-1.4deg); } to { transform: rotate(1.4deg) translateY(3px); } }
  @keyframes turn { from { transform: rotate(-13deg); } to { transform: rotate(15deg); } }
  @keyframes hand { to { transform: rotate(360deg); } }
</style>
