<script lang="ts">
  // Bard mode: what stands on a head. Drawn around the middle of a head 104 wide and 92 high.
  let { name }: { name: string } = $props();
</script>

{#if name === 'feather'}
  <path class="plume" d="M34 -44 C52 -84 84 -84 92 -62 C80 -66 74 -62 70 -56 C64 -58 58 -52 54 -46 C48 -48 40 -44 36 -38Z" fill="#ffd06b" stroke="#2b1b34" stroke-width="3" stroke-linejoin="round" />
  <path d="M-56 -22 C-60 -58 -26 -72 8 -66 C40 -60 56 -44 54 -24 C30 -34 -22 -36 -56 -22Z" fill="var(--c1)" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M-60 -20 C-24 -38 30 -36 58 -22 C60 -16 56 -12 50 -14 C24 -26 -22 -26 -52 -10 C-60 -8 -64 -16 -60 -20Z" fill="var(--c2)" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
{:else if name === 'fedora'}
  <path d="M-36 -30 C-38 -60 -26 -72 -10 -66 C-4 -62 4 -62 10 -66 C28 -72 38 -58 36 -30Z" fill="#5b5870" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M-37 -40 C-14 -34 14 -34 37 -40 L36 -28 C14 -24 -14 -24 -36 -28Z" fill="#2f2c40" />
  <path d="M-66 -26 C-34 -38 34 -38 66 -26 C60 -12 28 -18 0 -18 C-28 -18 -60 -12 -66 -26Z" fill="#5b5870" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
{:else if name === 'bubble'}
  <circle cy="-6" r="66" fill="rgba(160,230,255,.16)" stroke="#bdf3ff" stroke-width="3.4" />
  <path d="M-46 -40 C-36 -54 -22 -60 -10 -62" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".85" />
  <path d="M0 -72 V-86" stroke="#2b1b34" stroke-width="4" /><circle class="blink-light" cy="-90" r="6" fill="#ff5fa2" stroke="#2b1b34" stroke-width="3" />
{:else if name === 'beanie'}
  <circle cy="-66" r="10" fill="#fff3da" stroke="#2b1b34" stroke-width="3.4" />
  <path d="M-52 -18 C-56 -54 -28 -64 0 -64 C28 -64 56 -54 52 -18Z" fill="var(--c1)" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M-55 -28 C-24 -36 24 -36 55 -28 L55 -14 C24 -24 -24 -24 -55 -14Z" fill="var(--c2)" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
{:else if name === 'phones'}
  <path d="M-54 -2 C-60 -72 60 -72 54 -2" fill="none" stroke="#2b1b34" stroke-width="11" /><path d="M-54 -2 C-60 -72 60 -72 54 -2" fill="none" stroke="var(--c2)" stroke-width="5" />
  <rect x="-66" y="-16" width="20" height="32" rx="9" fill="var(--c1)" stroke="#2b1b34" stroke-width="3.4" /><rect x="46" y="-16" width="20" height="32" rx="9" fill="var(--c1)" stroke="#2b1b34" stroke-width="3.4" />
{:else if name === 'tophat'}
  <path d="M-30 -32 L-34 -92 C-16 -98 16 -98 34 -92 L30 -32Z" fill="#3c3552" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M-31 -48 C-12 -43 12 -43 31 -48 L30 -34 H-30Z" fill="var(--c1)" />
  <path d="M-54 -30 C-24 -42 24 -42 54 -30 C48 -20 -48 -20 -54 -30Z" fill="#3c3552" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
{:else if name === 'witch'}
  <path d="M-34 -28 C-20 -60 -8 -84 26 -106 C18 -84 30 -58 36 -28Z" fill="#4b3a78" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M-32 -42 C-10 -36 14 -36 34 -42 L36 -28 H-34Z" fill="#ff9b3d" />
  <path d="M-68 -24 C-34 -40 34 -40 68 -24 C48 -14 -48 -14 -68 -24Z" fill="#4b3a78" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
{:else if name === 'tricorn'}
  <path d="M-62 -34 C-40 -74 40 -74 62 -34 C36 -20 -36 -20 -62 -34Z" fill="#34476f" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M-60 -36 C-38 -48 -14 -44 0 -28 C14 -44 38 -48 60 -36 C36 -20 -36 -20 -60 -36Z" fill="#4a63a0" stroke="#ffd06b" stroke-width="3.4" stroke-linejoin="round" />
  <circle cy="-50" r="6" fill="#fff3da" /><path d="M-8 -40 L8 -34 M8 -40 L-8 -34" stroke="#fff3da" stroke-width="3" stroke-linecap="round" />
{:else if name === 'laurel'}
  <g fill="#9fd36a" stroke="#2b1b34" stroke-width="2.6">
    {#each [-60, -40, -20, 20, 40, 60] as a (a)}<ellipse cx="0" cy="-49" rx="7" ry="13" transform={`rotate(${a}) rotate(${a < 0 ? 55 : -55} 0 -49)`} />{/each}
  </g>
{:else if name === 'crown'}
  <path d="M-34 -30 L-40 -68 L-18 -50 L0 -76 L18 -50 L40 -68 L34 -30 C14 -24 -14 -24 -34 -30Z" fill="#ffd06b" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <circle cy="-42" r="5" fill="#e8506e" />
{:else if name === 'helm'}
  <path class="plume" d="M0 -58 C10 -92 44 -92 54 -70 C38 -74 26 -64 16 -54Z" fill="#e8506e" stroke="#2b1b34" stroke-width="3" stroke-linejoin="round" />
  <path d="M-54 -14 C-58 -76 58 -76 54 -14 L34 -18 C22 -30 -22 -30 -34 -18Z" fill="#c6cfe2" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M0 -58 V-28" stroke="#8d98b5" stroke-width="5" />
{:else if name === 'bonnet'}
  <path d="M-58 6 C-72 -70 72 -70 58 6 C48 -34 -48 -34 -58 6Z" fill="#fff3da" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M-50 -24 C-20 -44 20 -44 50 -24" fill="none" stroke="var(--c1)" stroke-width="7" />
{:else if name === 'cap'}
  <path d="M-52 -24 C-54 -62 50 -66 52 -26 C26 -34 -26 -34 -52 -24Z" fill="#8a6f5a" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M-58 -22 C-34 -38 10 -36 18 -30 C-4 -22 -40 -18 -58 -22Z" fill="#6d5645" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
{:else if name === 'deerstalker'}
  <path d="M-46 -26 C-50 -70 50 -70 46 -26Z" fill="#b18a5b" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <path d="M-20 -58 L-22 -30 M2 -62 V-30 M24 -56 L24 -30 M-44 -42 H44" stroke="#8a6640" stroke-width="3" />
  <path d="M-66 -22 C-44 -38 44 -38 66 -22 C44 -20 -44 -20 -66 -22Z" fill="#b18a5b" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
{:else if name === 'nightcap'}
  <path class="plume" d="M-50 -20 C-46 -66 20 -84 58 -48 C70 -34 74 -16 72 0 C62 -10 52 -22 50 -20Z" fill="#7fa7ff" stroke="#2b1b34" stroke-width="3.4" stroke-linejoin="round" />
  <circle cx="72" cy="4" r="9" fill="#fff3da" stroke="#2b1b34" stroke-width="3" />
  <path d="M-56 -16 C-26 -32 26 -32 56 -16 C58 -8 54 -4 50 -6 C24 -20 -24 -20 -50 -6 C-56 -4 -60 -10 -56 -16Z" fill="#fff3da" stroke="#2b1b34" stroke-width="3.4" />
{/if}
