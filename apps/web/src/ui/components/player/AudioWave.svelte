<script lang="ts">
  // Plan 1.3 Task 5: audio wave visualizer using Web Audio API.
  // Calls setVisualizer(true) on mount when animated, releases it on unmount.
  // Uses readFrequency → binsForVoice → smoothLevels to draw the wave.
  //
  // There is one line, and it is the wave: it follows the sound, and lies flat
  // along the bottom edge when the book is paused or silent. While a book plays
  // and its sound can't be followed (animation off, reduced motion, an element
  // outside Web Audio) there is no line at all: a flat one would say "silent".
  import { onMount, onDestroy, untrack } from 'svelte';
  import { getAppContext } from '../../stores/app';
  import { binsForVoice, smoothLevels } from '../../waveLevels';

  interface Props {
    animated: boolean;
    playing: boolean;
    color: string;
    /** The controls show, and the wave passes behind their names. */
    behind?: boolean;
  }
  let { animated, playing, color, behind = false }: Props = $props();

  const ctx = getAppContext();
  let canvas: HTMLCanvasElement;
  let animationId: number | null = null;
  let isVisible = true;
  let reducedMotion = false;

  // Wave state: 48 bins for the voice band.
  const NUM_BINS = 48;
  const FFT_SIZE = 2048; // EffectsRig analyser fftSize (effects.ts line 221).
  let freqData = new Uint8Array(256); // 256 bytes is enough; voice band fits in first ~190 bins.
  let levels = new Float32Array(NUM_BINS);
  let prevLevels = new Float32Array(NUM_BINS);
  let shown = 1; // how much of the line there is, 0 to 1; it fades rather than blinks

  // Cached resolved color (rgb string for canvas), keyed on the raw variable
  // value so a tint change (or the 600ms cover-tint transition) re-resolves.
  let cachedRaw = '';
  let cachedColor: string | null = null;

  // Resolve the color prop from the root's computed variable. The old
  // detached-probe version cached the first frame's value, which is the
  // pre-tint default before TintHost applies the book colour, so the wave
  // stayed on the palette violet for the whole session.
  function resolveColor(): string {
    let raw = color;
    const match = color.match(/var\((--[^),]+)/);
    if (match) raw = getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim();
    if (raw && raw !== cachedRaw) {
      cachedRaw = raw;
      const rgbMatch = raw.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      const hexMatch = raw.match(/^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i);
      if (rgbMatch) {
        cachedColor = `rgb(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]})`;
      } else if (hexMatch) {
        cachedColor = `rgb(${parseInt(hexMatch[1], 16)}, ${parseInt(hexMatch[2], 16)}, ${parseInt(hexMatch[3], 16)})`;
      }
    }

    // Default fallback until the variable resolves.
    return cachedColor ?? 'rgb(139, 127, 240)';
  }

  // One frame of the moving wave.
  function drawWave(): void {
    if (!canvas || !ctx?.controller) return;
    const sampleRate = ctx.controller.readFrequency(freqData);
    if (sampleRate > 0) binsForVoice(freqData, sampleRate, FFT_SIZE, levels);
    else levels.fill(0);
    smoothLevels(prevLevels, levels);
    shown += ((sampleRate > 0 || !playing ? 1 : 0) - shown) * 0.15;
    paint();
  }

  // The wave at a standstill: flat when paused. While playing, a wave caught
  // in motion stays as it was (the player is being dragged), else no line.
  function drawStill(): void {
    if (!playing) {
      prevLevels.fill(0);
      shown = 1;
    } else if (!hasSignal()) {
      shown = 0;
    }
    paint();
  }

  function hasSignal(): boolean {
    return prevLevels.some((level) => level > 0.01);
  }

  // Draw the line through the smoothed levels, with a soft light under it.
  function paint(): void {
    const c = canvas?.getContext('2d');
    if (!c) return;
    const w = canvas.width;
    const h = canvas.height;
    c.clearRect(0, 0, w, h);
    if (shown < 0.01) return;

    const rgb = resolveColor();
    const tint = (alpha: number): string => rgb.replace('rgb', 'rgba').replace(')', `, ${(alpha * shown).toFixed(3)})`);
    const thick = Math.max(3, 2 * devicePixelRatio);

    // Edge to edge, each bin the control point between two midpoints (as in
    // the mockup): that joins the bins without corners.
    const xAt = (i: number): number => (i / (NUM_BINS - 1)) * w;
    const yAt = (i: number): number => h - thick / 2 - prevLevels[i] * h * 0.8;
    const trace = (): void => {
      c.beginPath();
      c.moveTo(0, yAt(0));
      for (let i = 1; i < NUM_BINS; i++) {
        c.quadraticCurveTo(xAt(i - 1), yAt(i - 1), (xAt(i - 1) + xAt(i)) / 2, (yAt(i - 1) + yAt(i)) / 2);
      }
      c.lineTo(w, yAt(NUM_BINS - 1));
    };

    if (hasSignal()) {
      trace();
      c.lineTo(w, h - thick / 2); // no lower: a strip under a flat stretch would be a line again
      c.lineTo(0, h - thick / 2);
      c.closePath();
      const gradient = c.createLinearGradient(0, 0, 0, h);
      gradient.addColorStop(0, tint(0));
      gradient.addColorStop(1, tint(0.18));
      c.fillStyle = gradient;
      c.fill();
    }

    trace();
    c.lineWidth = thick;
    c.lineJoin = 'round';
    // While there is sound, the line fades where the wave touches the bottom,
    // so that no flat stretch stays there; in silence all of it comes back.
    const silence = 1 - Math.min(1, Math.max(...prevLevels) / 0.08);
    const along = c.createLinearGradient(0, 0, w, 0);
    for (let i = 0; i < NUM_BINS; i++) {
      along.addColorStop(i / (NUM_BINS - 1), tint(0.45 * Math.max(silence, Math.min(1, prevLevels[i] / 0.05))));
    }
    c.strokeStyle = along;
    c.shadowBlur = 10;
    c.shadowColor = tint(0.7);
    c.stroke();
    c.shadowBlur = 0;
  }

  // Match the bitmap to the box. Setting either size clears the canvas, so a
  // still wave (reduced motion, animation off) is drawn again.
  function fitCanvas(): void {
    const rect = canvas.getBoundingClientRect();
    const w = Math.round(rect.width * devicePixelRatio);
    const h = Math.round(rect.height * devicePixelRatio);
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    if (!shouldAnimate()) drawStill();
  }

  // Animation loop.
  function animate(): void {
    if (!isVisible || !shouldAnimate()) return;
    drawWave();
    animationId = requestAnimationFrame(animate);
  }

  // Determine if we should animate based on props and reduced motion.
  function shouldAnimate(): boolean {
    return animated && !reducedMotion;
  }

  // Handle visibility changes (pause when tab is hidden).
  function handleVisibilityChange(): void {
    isVisible = !document.hidden;
    if (isVisible && shouldAnimate()) {
      animate();
    } else if (animationId !== null) {
      cancelAnimationFrame(animationId);
      animationId = null;
    }
  }

  // Handle reduced motion changes.
  function handleReducedMotionChange(e: MediaQueryListEvent): void {
    reducedMotion = e.matches;
    if (!shouldAnimate()) {
      // Stop the loop; no half-finished wave stays behind.
      if (animationId !== null) {
        cancelAnimationFrame(animationId);
        animationId = null;
      }
      ctx?.controller.setVisualizer(false);
      prevLevels.fill(0);
      drawStill();
    } else if (isVisible) {
      // Restart the loop.
      ctx?.controller.setVisualizer(true);
      animate();
    }
  }

  // React to animated prop changes using $effect.
  function setupEffect(): void {
    if (!canvas || !ctx?.controller) return;

    if (shouldAnimate()) {
      ctx.controller.setVisualizer(true);
      if (isVisible && animationId === null) {
        untrack(animate); // its frames read `playing`; only a still wave waits for it
      }
    } else {
      // Stop the loop and release visualizer.
      if (animationId !== null) {
        cancelAnimationFrame(animationId);
        animationId = null;
      }
      ctx.controller.setVisualizer(false);
      drawStill();
    }
  }

  onMount(() => {
    // F10: the bitmap follows the box, so a resize never stretches the wave.
    fitCanvas();
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fitCanvas);
    resizeObserver?.observe(canvas);

    // Check reduced motion preference.
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion = motionQuery.matches;
    motionQuery.addEventListener('change', handleReducedMotionChange);

    // Listen for visibility changes.
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Initial setup based on animated prop and reduced motion.
    setupEffect();

    return () => {
      motionQuery.removeEventListener('change', handleReducedMotionChange);
      resizeObserver?.disconnect();
    };
  });

  onDestroy(() => {
    // Release the visualizer on unmount.
    ctx?.controller.setVisualizer(false);

    // Stop animation.
    if (animationId !== null) {
      cancelAnimationFrame(animationId);
    }

    document.removeEventListener('visibilitychange', handleVisibilityChange);
  });

  // Watch for animated prop changes using $effect (runes mode).
  $effect(() => {
    // Access the reactive dependencies.
    void animated;
    void reducedMotion;
    setupEffect();
  });
</script>

<canvas bind:this={canvas} class={['audio-wave', behind && playing ? 'faint' : '']} aria-hidden="true"></canvas>

<style>
  .audio-wave {
    position: fixed; /* F7: spans the window, over the backdrop, under everything else */
    bottom: 0;
    left: 0;
    width: 100%;
    height: 28%;
    pointer-events: none;
    z-index: -1;
    transition: opacity 0.45s; /* as the controls fade */
  }

  /* Only while it moves: at a standstill it lies below all of them. */
  .faint {
    opacity: 0.35;
  }
</style>