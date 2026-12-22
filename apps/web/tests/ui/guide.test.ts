// @vitest-environment jsdom
/** Plan 1.2 Task 13 (M12): the bundled guide is real HTML, built from the Markdown at build time. */
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/svelte';
import GuideScreen from '../../src/ui/screens/Guide.svelte';
import { markdownToHtml } from '../../build/markdown';

afterEach(() => cleanup());

it('guide renders headings and links, no raw markdown', () => {
  render(GuideScreen);
  expect(screen.getByRole('heading', { level: 2, name: /Create a project/ })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'https://console.cloud.google.com/' })).toHaveAttribute('href', 'https://console.cloud.google.com/');
  const text = document.body.textContent ?? '';
  expect(text).not.toMatch(/\*\*|^#+ |\n## /m);
  expect(text).not.toContain('Plan 5');
  expect(screen.getAllByRole('table')).toHaveLength(1);
});

it('the two scopes have copy buttons', () => {
  render(GuideScreen);
  expect(screen.getByRole('button', { name: 'Copy https://www.googleapis.com/auth/drive.readonly' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Copy https://www.googleapis.com/auth/drive.appdata' })).toBeInTheDocument();
});

it('the converter handles the guide constructs and escapes HTML', () => {
  const html = markdownToHtml(
    [
      '# Title',
      '',
      '> A note with **bold**.',
      '',
      '1. Go to https://example.com/ now.',
      '2. Name it `a<b>`.',
      '   - nested [link](https://x.test/y)',
      '',
      '| A | B |',
      '|---|---|',
      '| 1 | `2` |',
    ].join('\n'),
  );
  expect(html).toContain('<h1>Title</h1>');
  expect(html).toContain('<blockquote><p>A note with <strong>bold</strong>.</p></blockquote>');
  expect(html).toContain('<a href="https://example.com/">https://example.com/</a> now.');
  expect(html).toContain('<code>a&lt;b&gt;</code>');
  expect(html).toMatch(/<ol><li>.*<\/li><li>.*<ul><li>nested <a href="https:\/\/x.test\/y">link<\/a><\/li><\/ul><\/li><\/ol>/s);
  expect(html).toContain('<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td><code>2</code></td></tr></tbody></table>');
});
