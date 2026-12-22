/// <reference types="svelte" />
/// <reference types="vite/client" />

declare module '*.svelte' {
  import type { Component } from 'svelte';
  const component: Component<Record<string, unknown>>;
  export default component;
}
/** Plan 1.2 Task 13 (M12): Markdown converted to HTML at build time (`build/markdown.ts`). */
declare module '*.md?html' {
  const html: string;
  export default html;
}
