<script lang="ts">
  // Plan 1.3 Task 5: live cover background with three blurred copies.
  // When animated=false or prefers-reduced-motion, the backdrop holds still.
  // Plan 1.4 Task 5: `cover-dark` puts a stronger dark layer over the copies;
  // `minimal` is the page's flat near-black, with no copies at all.
  import type { BackdropPicture } from '../../bookBackdrop.svelte';
  import type { PlayerBackground } from '../../stores/playerPrefs';
  import { placeholderGradient } from '../../theme/coverTint';

  interface Props {
    coverUrl?: string;
    seed: string;
    animated: boolean;
    /** Holds the copies where they are. */
    paused?: boolean;
    background: PlayerBackground;
    /** The user's own, for `picture`. */
    picture?: BackdropPicture | null;
  }
  let { coverUrl, seed, animated, paused = false, background, picture = null }: Props = $props();

  const minimal = $derived(background === 'minimal');
  const darkLayer = $derived(background === 'cover-dark' ? 'rgba(4, 8, 9, 0.78)' : 'rgba(4, 10, 11, 0.5)');

  // Determine if we should use a cover image or placeholder gradient.
  const hasCover = $derived(!!coverUrl);
  const gradient = $derived(placeholderGradient(seed));

  // Keyframe animations for the three copies (from mockups).
  // m1: to{transform:translate(18%,12%) rotate(140deg) scale(1.15)} 22s
  // m2: to{transform:translate(-22%,15%) rotate(-160deg) scale(.9)} 27s
  // m3: to{transform:translate(10%,-20%) rotate(120deg) scale(1.2)} 31s
  // All ease-in-out infinite alternate.
</script>

<div class={['player-backdrop', paused ? 'paused' : '']} aria-hidden="true">
  <!-- Base layer -->
  <div class="backdrop-base" style:background={minimal ? '#0b0b0d' : '#060f10'}></div>

  <!-- Three blurred copies of the cover (or placeholder gradients) -->
  {#if background === 'picture' && picture}
    <div class="backdrop-picture" style:background-image={`url("${picture.url}")`} style:--shade={picture.shade}></div>
  {:else if minimal}
    <!-- nothing over the base -->
  {:else if hasCover}
    <!-- Cover images -->
    <img
      class="backdrop-copy copy-1"
      src={coverUrl}
      alt=""
      aria-hidden="true"
      style:animation={animated ? 'm1 22s ease-in-out infinite alternate' : ''}
    />
    <img
      class="backdrop-copy copy-2"
      src={coverUrl}
      alt=""
      aria-hidden="true"
      style:animation={animated ? 'm2 27s ease-in-out infinite alternate' : ''}
    />
    <img
      class="backdrop-copy copy-3"
      src={coverUrl}
      alt=""
      aria-hidden="true"
      style:animation={animated ? 'm3 31s ease-in-out infinite alternate' : ''}
    />
  {:else}
    <!-- Placeholder gradient divs -->
    <div
      class="backdrop-copy copy-1"
      style:background-image={gradient}
      style:animation={animated ? 'm1 22s ease-in-out infinite alternate' : ''}
    ></div>
    <div
      class="backdrop-copy copy-2"
      style:background-image={gradient}
      style:animation={animated ? 'm2 27s ease-in-out infinite alternate' : ''}
    ></div>
    <div
      class="backdrop-copy copy-3"
      style:background-image={gradient}
      style:animation={animated ? 'm3 31s ease-in-out infinite alternate' : ''}
    ></div>
  {/if}

  <!-- Dark layer on top -->
  {#if !minimal && !(background === 'picture' && picture)}<div class="backdrop-dark" style:background={darkLayer}></div>{/if}
</div>

<style>
  /* F7: the whole window, behind the sidebar too: the lowest layer of the scene. */
  .player-backdrop {
    position: fixed;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    z-index: -1;
  }

  .backdrop-base {
    position: absolute;
    inset: 0;
  }

  .backdrop-picture {
    position: absolute;
    inset: 0;
    background: center / cover no-repeat;
    animation: picture-in 0.4s;
  }

  /* Dark where text and controls are, the more the brighter it is: at the top, and from the title down. Around the cover it stays clear. */
  .backdrop-picture::after {
    content: '';
    position: absolute;
    inset: 0;
    --top: clamp(0.5, var(--shade) * 1.3, 0.85);
    background: linear-gradient(
      rgb(10 10 12 / var(--top)) 7%,
      rgb(10 10 12 / calc(var(--top) * 0.6)) 13%,
      rgb(10 10 12 / calc(var(--shade) * 0.3)) 20%,
      rgb(10 10 12 / calc(var(--shade) * 0.3)) 38%,
      rgb(10 10 12 / 0.8) 58%,
      rgb(10 10 12 / 0.9)
    );
  }

  @media (min-width: 900px) {
    /* And under the rail. */
    .backdrop-picture::before {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(to right, rgb(10 10 12 / clamp(0.5, var(--shade) * 1.3, 0.85)) calc(var(--rail) * 0.7), transparent calc(var(--rail) * 2));
    }
  }

  @keyframes picture-in {
    from {
      opacity: 0;
    }
  }

  .backdrop-copy {
    position: absolute;
    width: 85%;
    aspect-ratio: 1;
    border-radius: 30%;
    filter: blur(55px) saturate(1.25);
    opacity: 0.5;
    object-fit: cover;
  }

  .paused .backdrop-copy {
    animation-play-state: paused !important; /* over the inline animation */
  }

  .copy-1 {
    left: -18%;
    top: -25%;
  }

  .copy-2 {
    right: -22%;
    top: 5%;
  }

  .copy-3 {
    left: 12%;
    bottom: -48%;
  }

  /* Tall windows: the same scene turned on its side, sized from the height.
     Sized from the width, the copies were a third as big under the same blur,
     which mixed a cover's colours into one and left the lower half empty. */
  @media (max-aspect-ratio: 1/1) {
    .backdrop-copy {
      width: auto;
      height: 85%;
      filter: blur(min(55px, 4.3vh)) saturate(1.25);
    }

    .copy-1 {
      left: -25vh;
      top: -18%;
    }

    .copy-2 {
      left: 5vw;
      right: auto;
      top: auto;
      bottom: -22%;
    }

    .copy-3 {
      left: auto;
      right: -48vh;
      top: 12%;
      bottom: auto;
    }
  }

  .backdrop-dark {
    position: absolute;
    inset: 0;
  }

  /* Reduced motion: no animation */
  @media (prefers-reduced-motion: reduce) {
    .backdrop-copy,
    .backdrop-picture {
      animation: none !important;
    }
  }
</style>