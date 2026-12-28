// @vitest-environment jsdom
/** Plan 4.1 Task 5: every cover is drawn by `CoverArt`: whole, with its own colours beside it. */
import { render } from '@testing-library/svelte';
import { createRawSnippet, tick } from 'svelte';
import { beforeEach, describe, expect, it } from 'vitest';
import CoverArt from '../../src/ui/components/CoverArt.svelte';
import type { CoverLook } from '../../src/ui/coverLook';
import { coverLooks, coverUrls, placeholderGradient } from '../../src/ui/stores/app';

const SIDES: [string, string] = ['#aa0000', '#0000bb'];

beforeEach(() => {
  coverUrls.set({ b: 'blob:b' });
  coverLooks.set({});
});

function art(look: CoverLook | null, props: Partial<{ shape: 'own' | 'tall'; ebook: boolean; alt: string; class: string }> = {}): HTMLElement {
  coverLooks.set(look ? { b: look } : {});
  const { container } = render(CoverArt, { bookId: 'b', title: 'Tress', ...props });
  return container.querySelector<HTMLElement>('.cover-art')!;
}
/** Expects this gradient beside the cover, and that it is there at all. */
function expectBeside(el: HTMLElement, gradient: string): void {
  const same = document.createElement('i'); // the browser writes colours its own way
  same.style.backgroundImage = `linear-gradient(${gradient})`;
  expect(same.style.backgroundImage).toContain('gradient');
  expect(el.style.backgroundImage.replace('url("blob:b"), ', '')).toBe(same.style.backgroundImage);
}

const shapeOf = (el: HTMLElement) => Number(el.style.getPropertyValue('--shape'));

describe('in its own shape', () => {
  it.each([1, 0.975, 1.025])('a cover of ratio %s fills it', (ratio) => {
    const el = art({ ratio, sides: SIDES });
    expect(el).toHaveClass('fills');
    expect(el.style.backgroundImage).toBe('url("blob:b")');
    expect(shapeOf(el)).toBe(1);
  });

  it.each([0.5, 0.65, 0.75, 0.9])('a tall cover of ratio %s has a frame of that shape, and nothing beside it', (ratio) => {
    const el = art({ ratio, sides: SIDES });
    expect(el).toHaveClass('own', 'fills');
    expect(shapeOf(el)).toBeCloseTo(ratio, 3);
    expect(el.style.backgroundImage).toBe('url("blob:b")');
  });

  it('a very narrow one stands whole between its left and right colours', () => {
    const el = art({ ratio: 0.25, sides: SIDES });
    expect(el).not.toHaveClass('fills');
    expect(shapeOf(el)).toBe(0.5);
    expectBeside(el, 'to right, #aa0000 25.0%, #0000bb 75.0%');
  });

  it("before an ebook's cover is known, or without one, the frame is tall already", () => {
    expect(shapeOf(art(null, { ebook: true }))).toBeCloseTo(2 / 3, 3);
    coverUrls.set({});
    expect(shapeOf(art(null, { ebook: true }))).toBeCloseTo(2 / 3, 3);
    expect(shapeOf(art(null))).toBe(1);
  });

  it('a wide cover stands whole between its top and bottom colours', () => {
    const el = art({ ratio: 2, sides: SIDES });
    expect(el).not.toHaveClass('fills');
    expectBeside(el, 'to bottom, #aa0000 25.0%, #0000bb 75.0%');
  });
});

describe('in a tall frame', () => {
  it('a cover of 2:3 fills it', () => {
    const el = art({ ratio: 0.667, sides: SIDES }, { shape: 'tall' });
    expect(el).toHaveClass('tall', 'fills');
  });

  it('a square and a wide cover stand whole between their top and bottom colours', () => {
    expectBeside(art({ ratio: 1, sides: SIDES }, { shape: 'tall' }), 'to bottom, #aa0000 16.7%, #0000bb 83.3%');
    expectBeside(art({ ratio: 4 / 3, sides: SIDES }, { shape: 'tall' }), 'to bottom, #aa0000 25.0%, #0000bb 75.0%');
  });

  it('one a little less tall has bars above and below in the colours of its sides, without a seam', () => {
    const el = art({ ratio: 0.8, sides: SIDES }, { shape: 'tall' });
    expect(el).not.toHaveClass('fills');
    expectBeside(el, 'to right, #aa0000 0.0%, #0000bb 100.0%');
  });
});

it('before its look is known the cover shows whole, with nothing beside it', async () => {
  const el = art(null);
  expect(el).not.toHaveClass('fills');
  expect(el.style.backgroundImage).toBe('url("blob:b")');
  coverLooks.set({ b: { ratio: 2, sides: SIDES } });
  await tick();
  expectBeside(el, 'to bottom, #aa0000 25%, #0000bb 75%');
});

it('without a cover: the gradient with the title', () => {
  coverUrls.set({});
  const el = art(null, { class: 'cover' });
  expect(el).toHaveClass('cover', 'placeholder');
  expect(el).toHaveAttribute('data-title', 'Tress');
  expect(el).toHaveAttribute('data-initial', 'T');
  const same = document.createElement('i');
  same.style.background = placeholderGradient('b');
  expect(el.style.background).toBe(same.style.background);
});

it('beside a title it is decoration; with `alt` it is a picture of that name', () => {
  expect(art(null)).toHaveAttribute('aria-hidden', 'true');
  const img = art({ ratio: 2, sides: SIDES }, { alt: 'Cover of Tress' });
  expect(img.tagName).toBe('IMG');
  expect(img).toHaveAttribute('src', 'blob:b');
  expect(img).toHaveAttribute('alt', 'Cover of Tress');
  expect(img).not.toHaveAttribute('aria-hidden');
  expectBeside(img, 'to bottom, #aa0000 25.0%, #0000bb 75.0%');
  coverUrls.set({});
  const none = art(null, { alt: 'Current cover' });
  expect(none).toHaveAttribute('role', 'img');
  expect(none).toHaveAttribute('aria-label', 'Current cover');
});

it('a picture given to it shows in place of the cover of the book', () => {
  coverLooks.set({ b: { ratio: 1, sides: SIDES } });
  const { container, rerender } = render(CoverArt, { bookId: 'b', title: 'T', picture: { url: 'blob:new', look: null } });
  const el = () => container.querySelector<HTMLElement>('.cover-art')!;
  expect(el().style.backgroundImage).toBe('url("blob:new")');
  expect(el()).not.toHaveClass('fills');
  void rerender({ picture: null });
  return tick().then(() => expect(el()).toHaveClass('placeholder'));
});

it('draws what belongs on the cover', () => {
  const children = createRawSnippet(() => ({ render: () => '<b>50%</b>' }));
  const { container } = render(CoverArt, { bookId: 'b', title: 'T', children });
  expect(container.querySelector('.cover-art b')).toHaveTextContent('50%');
});
