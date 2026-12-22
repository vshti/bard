// @vitest-environment jsdom
/**
 * Plan 1.3 Task 5: PlayerBackdrop component tests.
 *
 * Two tests:
 *  1. "backdrop renders three cover copies and none animate when animated is false"
 *  2. "backdrop uses the placeholder gradient without a cover"
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import PlayerBackdrop from '../../src/ui/components/player/PlayerBackdrop.svelte';

afterEach(() => {
  cleanup();
});

describe('PlayerBackdrop', () => {
  it('backdrop renders three cover copies and none animate when animated is false', () => {
    const { container } = render(PlayerBackdrop, {
      props: { coverUrl: 'https://example.com/cover.jpg', seed: 'test-book', animated: false, background: 'cover' },
    });

    // Three blurred copies should be present (img elements or gradient divs).
    const copies = container.querySelectorAll('.player-backdrop .backdrop-copy');
    expect(copies.length).toBe(3);

    // Each copy is aria-hidden and has no alt text.
    copies.forEach((copy) => {
      expect(copy.getAttribute('aria-hidden')).toBe('true');
    });

    // When animated=false, none of the copies should have an animation applied.
    // We check that the CSS class for animation is not present or that inline styles don't set animation.
    copies.forEach((copy) => {
      const style = (copy as HTMLElement).style;
      expect(style.animation || '').toBe('');
      expect(style.animationName || '').toBe('');
    });
  });

  it('backdrop uses the placeholder gradient without a cover', () => {
    const { container } = render(PlayerBackdrop, {
      props: { coverUrl: undefined, seed: 'no-cover-book', animated: true, background: 'cover' },
    });

    // Without a cover URL, the backdrop should use placeholder gradient divs instead of img elements.
    const copies = container.querySelectorAll('.player-backdrop .backdrop-copy');
    expect(copies.length).toBe(3);

    // Each copy should be a div with a background-image style (the placeholder gradient).
    copies.forEach((copy) => {
      expect(copy.tagName.toLowerCase()).toBe('div');
      const style = (copy as HTMLElement).style;
      expect(style.backgroundImage || '').toContain('linear-gradient');
    });
  });

  // Plan 1.4 Task 5: the three backgrounds.
  it.each([
    ['cover', 'rgba(4, 10, 11, 0.5)'],
    ['cover-dark', 'rgba(4, 8, 9, 0.78)'],
  ] as const)('%s keeps the moving copies under %s', (background, layer) => {
    const { container } = render(PlayerBackdrop, {
      props: { coverUrl: 'https://example.com/cover.jpg', seed: 's', animated: true, background },
    });
    expect(container.querySelectorAll('.backdrop-copy')).toHaveLength(3);
    expect(container.querySelector<HTMLElement>('.backdrop-dark')!.style.background).toBe(layer);
    expect(container.querySelector<HTMLElement>('.backdrop-base')!.style.background).toBe('rgb(6, 15, 16)');
  });

  it('minimal is one flat near-black layer', () => {
    const { container } = render(PlayerBackdrop, {
      props: { coverUrl: 'https://example.com/cover.jpg', seed: 's', animated: true, background: 'minimal' },
    });
    expect(container.querySelectorAll('.backdrop-copy, .backdrop-dark')).toHaveLength(0);
    expect(container.querySelector<HTMLElement>('.backdrop-base')!.style.background).toBe('rgb(11, 11, 13)');
  });
});
