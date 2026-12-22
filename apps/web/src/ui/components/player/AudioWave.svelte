<script lang="ts">
  // Plan 1.3 Task 5: audio wave visualizer using Web Audio API.
  // Calls setVisualizer(true) on mount when animated, releases it on unmount.
  // Uses readFrequency → binsForVoice → smoothLevels to draw the wave.
  import { onMount, onDestroy } from 'svelte';
  import { getAppContext } from '../../stores/app';
  import { binsForVoice, smoothLevels } from '../../waveLevels';

  interface Props {
    animated: boolean;
    color: string;
  }
  let { animated, color }: Props = $props();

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

  // Draw the wave on the canvas.
  function drawWave(): void {
    if (!canvas || !ctx?.controller) return;

    const c = canvas.getContext('2d');
    if (!c) return;

    const w = canvas.width;
    const h = canvas.height;

    // Clear the canvas.
    c.clearRect(0, 0, w, h);

    // Read frequency data from the controller.
    const sampleRate = ctx.controller.readFrequency(freqData);
    if (sampleRate === 0) {
      // Silent or no audio: draw only the base line.
      drawBaseLine(c, w, h);
      return;
    }

    // Map frequency data to display bins using the correct fftSize.
    binsForVoice(freqData, sampleRate, FFT_SIZE, levels);

    // Apply smoothing (modifies prevLevels in place).
    smoothLevels(prevLevels, levels);

    // Check if any smoothed levels are non-zero.
    let hasSignal = false;
    for (let i = 0; i < NUM_BINS; i++) {
      if (prevLevels[i] > 0.01) {
        hasSignal = true;
        break;
      }
    }
    if (!hasSignal) {
      drawBaseLine(c, w, h);
      return;
    }

    // Draw the filled curve with gradient using smoothed levels.
    const resolvedColor = resolveColor();

    c.beginPath();
    c.moveTo(0, h);

    // Edge to edge, each bin the control point between two midpoints (as in
    // the mockup): that joins the bins without corners.
    const xAt = (i: number): number => (i / (NUM_BINS - 1)) * w;
    const yAt = (i: number): number => h - 3 - prevLevels[i] * h * 0.8;
    c.lineTo(xAt(0), yAt(0));
    for (let i = 1; i < NUM_BINS; i++) {
      c.quadraticCurveTo(xAt(i - 1), yAt(i - 1), (xAt(i - 1) + xAt(i)) / 2, (yAt(i - 1) + yAt(i)) / 2);
    }
    c.lineTo(w, yAt(NUM_BINS - 1));

    c.lineTo(w, h);
    c.closePath();

    // Create vertical gradient: transparent at top, color at bottom.
    const gradient = c.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, resolvedColor.replace('rgb', 'rgba').replace(')', ', 0)'));
    gradient.addColorStop(1, resolvedColor.replace('rgb', 'rgba').replace(')', ', 0.18)'));

    c.fillStyle = gradient;
    c.fill();

    // Draw the base line with glow.
    drawBaseLine(c, w, h);
  }

  // Draw the static base line at the bottom.
  function drawBaseLine(c: CanvasRenderingContext2D, w: number, h: number): void {
    const resolvedColor = resolveColor();

    c.shadowBlur = 10;
    c.shadowColor = resolvedColor.replace('rgb', 'rgba').replace(')', ', 0.7)');
    c.fillStyle = resolvedColor.replace('rgb', 'rgba').replace(')', ', 0.45)');
    c.fillRect(0, h - 3, w, 3);
    c.shadowBlur = 0;
  }

  // Match the bitmap to the box. Setting either size clears the canvas, so a
  // static wave (reduced motion, animation off) redraws its base line.
  function fitCanvas(): void {
    const rect = canvas.getBoundingClientRect();
    const w = Math.round(rect.width * devicePixelRatio);
    const h = Math.round(rect.height * devicePixelRatio);
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    const c = shouldAnimate() ? null : canvas.getContext('2d');
    if (c) drawBaseLine(c, w, h);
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
      // Stop the loop and draw static base line once.
      if (animationId !== null) {
        cancelAnimationFrame(animationId);
        animationId = null;
      }
      ctx?.controller.setVisualizer(false);
      if (canvas) {
        const c = canvas.getContext('2d');
        if (c) drawBaseLine(c, canvas.width, canvas.height);
      }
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
        animate();
      }
    } else {
      // Stop the loop and release visualizer.
      if (animationId !== null) {
        cancelAnimationFrame(animationId);
        animationId = null;
      }
      ctx.controller.setVisualizer(false);
      // Draw static base line once.
      const c = canvas.getContext('2d');
      if (c) drawBaseLine(c, canvas.width, canvas.height);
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

<canvas bind:this={canvas} class="audio-wave" aria-hidden="true"></canvas>

<style>
  .audio-wave {
    position: fixed; /* F7: spans the window, over the backdrop, under everything else */
    bottom: 0;
    left: 0;
    width: 100%;
    height: 28%;
    pointer-events: none;
    z-index: -1;
  }
</style>