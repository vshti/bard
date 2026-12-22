// @vitest-environment jsdom
/** Plan 1.2 Task 14 (m10): the non-blocking "Update ready" toast. */
import { render, screen } from '@testing-library/svelte';
import { afterEach, expect, it } from 'vitest';
import { updateReady } from '../../src/app/serviceWorker';
import UpdateToast from '../../src/ui/components/UpdateToast.svelte';

afterEach(() => updateReady.set(false));

it('shows Update ready · Reload only once an update has taken over', async () => {
  render(UpdateToast);
  expect(screen.queryByRole('status')).toBeNull();
  updateReady.set(true);
  const toast = await screen.findByRole('status');
  expect(toast).toHaveTextContent('Update ready');
  expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  // Not a dialog: nothing else on the page is blocked.
  expect(toast.closest('[aria-modal="true"]')).toBeNull();
});
