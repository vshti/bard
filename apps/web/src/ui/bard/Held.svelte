<script lang="ts">
  // Bard mode: what a hand holds. The hand is at 0,0.
  let { name }: { name: string } = $props();
</script>

<g stroke="#2b1b34" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
  {#if name === 'lyre'}
    <path d="M-14 16 C-30 4 -28 -18 -20 -30 C-16 -38 -20 -44 -26 -46" fill="none" stroke-width="11" /><path d="M14 16 C30 4 28 -18 20 -30 C16 -38 20 -44 26 -46" fill="none" stroke-width="11" />
    <path d="M-14 16 C-30 4 -28 -18 -20 -30 C-16 -38 -20 -44 -26 -46" fill="none" stroke="#ffd06b" stroke-width="6" /><path d="M14 16 C30 4 28 -18 20 -30 C16 -38 20 -44 26 -46" fill="none" stroke="#ffd06b" stroke-width="6" />
    <rect x="-25" y="-33" width="50" height="7" rx="3.5" fill="#e9a65a" /><path d="M-17 14 H17 L12 24 H-12Z" fill="#e9a65a" />
    <g class="strings" stroke="#fff3da" stroke-width="2"><path d="M-9 -26 V14" /><path d="M0 -26 V14" /><path d="M9 -26 V14" /></g>
  {:else if name === 'guitar'}
    <g transform="rotate(28)"><path d="M-5 -58 H5 V-6 H-5Z" fill="#8a5a3c" /><path d="M-7 -68 H7 V-56 H-7Z" fill="#6d4029" />
      <path d="M-15 -8 C-22 2 -12 8 -20 18 C-26 34 26 34 20 18 C12 8 22 2 15 -8 C8 -14 -8 -14 -15 -8Z" fill="#e08a45" /><circle cy="12" r="6" fill="#4a2a20" />
      <g class="strings" stroke="#fff3da" stroke-width="1.6"><path d="M-2 -54 V24" /><path d="M2 -54 V24" /></g></g>
  {:else if name === 'keytar'}
    <g transform="rotate(24)"><path d="M-10 -52 H4 L16 -20 V26 L-14 26Z" fill="#ff5fa2" /><rect x="-8" y="-16" width="18" height="36" rx="2" fill="#fff" /><path d="M-8 -8 H4 M-8 0 H4 M-8 8 H4 M-8 14 H4" stroke-width="2.4" /><circle cx="-2" cy="-34" r="4" fill="#7df9ff" stroke="none" /></g>
  {:else if name === 'fiddle'}
    <g transform="rotate(34)"><path d="M-4 -50 H4 V-8 H-4Z" fill="#6d4029" /><path d="M-11 -8 C-18 0 -8 6 -14 16 C-18 28 18 28 14 16 C8 6 18 0 11 -8Z" fill="#c9643a" /><g class="strings" stroke="#fff3da" stroke-width="1.6"><path d="M-2 -46 V20" /><path d="M2 -46 V20" /></g></g>
  {:else if name === 'sax'}
    <path d="M-8 -44 L2 -46 L8 8 C10 22 24 20 22 4 L20 -10 L36 -14 L36 8 C36 40 -2 38 -4 10Z" fill="#ffd06b" /><circle cx="2" cy="-20" r="3" fill="#e9a65a" /><circle cx="4" cy="-6" r="3" fill="#e9a65a" />
  {:else if name === 'squeezebox'}
    <rect x="-28" y="-16" width="14" height="36" rx="4" fill="#d9485f" /><rect x="22" y="-16" width="14" height="36" rx="4" fill="#d9485f" /><path class="bellows" d="M-14 -12 L-8 -16 L-2 -12 L4 -16 L10 -12 L16 -16 L22 -12 V16 L16 20 L10 16 L4 20 L-2 16 L-8 20 L-14 16Z" fill="#fff3da" />
  {:else if name === 'mic'}
    <path d="M0 24 V-10" stroke-width="7" /><rect x="-12" y="-46" width="24" height="38" rx="12" fill="#c6cfe2" /><path d="M-10 -34 H10 M-10 -26 H10 M-10 -18 H10" stroke-width="2" />
  {:else if name === 'sword'}
    <g transform="rotate(38)"><path d="M-5 -8 L-4 -58 L0 -68 L4 -58 L5 -8Z" fill="#e6edf8" /><path d="M-15 -8 H15" stroke-width="8" /><path d="M-13 -8 H13" stroke="#ffd06b" stroke-width="3.4" /><path d="M0 -4 V10" stroke-width="7" /></g>
  {:else if name === 'book'}
    <path d="M0 -14 C-10 -24 -26 -22 -30 -18 V10 C-24 6 -10 6 0 14 C10 6 24 6 30 10 V-18 C26 -22 10 -24 0 -14Z" fill="#fff3da" /><path d="M0 -14 V14 M-22 -10 L-8 -7 M-22 -2 L-8 1 M22 -10 L8 -7 M22 -2 L8 1" stroke-width="2" />
  {:else if name === 'lantern'}
    <path d="M-8 -4 C-8 -14 8 -14 8 -4" fill="none" /><rect x="-12" y="-4" width="24" height="28" rx="6" fill="#ffd06b" /><path class="flame" d="M0 0 C8 10 6 18 0 18 C-6 18 -8 10 0 0Z" fill="#ff8a3d" stroke="none" />
  {:else if name === 'umbrella'}
    <path d="M0 14 V-70" stroke-width="4" /><path d="M-52 -66 C-46 -110 46 -110 52 -66 C40 -74 30 -74 18 -66 C8 -74 -8 -74 -18 -66 C-30 -74 -40 -74 -52 -66Z" fill="var(--c1,#d9485f)" />
  {:else if name === 'cup'}
    <path d="M-12 -16 H12 L9 10 H-9Z" fill="#fff3da" /><path d="M-11 -8 H11 L10 0 H-10Z" fill="#c9643a" stroke="none" /><path class="steam" d="M-3 -22 C-8 -30 2 -32 -2 -40 M5 -22 C0 -30 10 -32 6 -40" fill="none" stroke="#fff" stroke-width="2.4" opacity=".7" />
  {:else if name === 'glass'}
    <path d="M-2 4 L-10 20" stroke-width="7" /><circle cx="6" cy="-12" r="17" fill="rgba(190,240,255,.55)" stroke-width="4" /><path d="M-2 -18 C0 -23 5 -25 9 -24" stroke="#fff" fill="none" />
  {:else if name === 'phone'}
    <rect x="-9" y="-22" width="19" height="32" rx="4" fill="#3c3552" /><rect x="-6" y="-18" width="13" height="22" rx="1" fill="#7df9ff" stroke="none" />
  {:else if name === 'rose'}
    <path d="M0 14 V-16" stroke="#5aa55a" stroke-width="4" /><circle cy="-22" r="10" fill="#e8506e" /><path d="M-4 -22 C-2 -28 6 -26 4 -20 C2 -16 -4 -18 -2 -22" fill="none" stroke-width="2" />
  {:else if name === 'staff'}
    <path d="M0 40 V-60" stroke-width="8" /><path d="M0 40 V-60" stroke="#a9754c" stroke-width="4" /><circle class="blink-light" cy="-68" r="10" fill="#7df9ff" />
  {:else if name === 'lance'}
    <path d="M-30 6 L92 -14 L-28 -4Z" fill="#fff3da" /><circle r="8" fill="#ffd06b" />
  {:else if name === 'skull'}
    <path d="M-14 -10 C-14 -32 14 -32 14 -10 L8 -4 V4 H-8 V-4Z" fill="#fff3da" /><circle cx="-5" cy="-14" r="3.4" fill="#2b1b34" /><circle cx="6" cy="-14" r="3.4" fill="#2b1b34" />
  {:else if name === 'gem'}
    <path d="M-14 -18 L-6 -28 H8 L16 -18 L1 2Z" fill="#7df9ff" /><path d="M-14 -18 H16 M-4 -18 L1 2 L8 -18" fill="none" stroke-width="2" />
  {:else if name === 'books'}
    <rect x="-22" y="0" width="44" height="12" rx="2" fill="#d9485f" /><rect x="-18" y="-12" width="40" height="12" rx="2" fill="#4a90a4" /><rect x="-22" y="-24" width="38" height="12" rx="2" fill="#ffd06b" /><rect x="-14" y="-36" width="34" height="12" rx="2" fill="#8c6bd1" />
  {:else if name === 'letter'}
    <rect x="-16" y="-14" width="32" height="22" rx="2" fill="#fff3da" /><path d="M-16 -13 L0 -1 L16 -13" fill="none" /><circle cy="-1" r="4" fill="#d9485f" stroke="none" />
  {:else if name === 'spade'}
    <path d="M0 -40 V20" stroke-width="7" /><path d="M0 -40 V16" stroke="#a9754c" stroke-width="3.4" /><path d="M-10 14 H10 V28 C10 36 -10 36 -10 28Z" fill="#c6cfe2" />
  {/if}
</g>
