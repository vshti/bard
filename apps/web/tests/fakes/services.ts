/**
 * Plan 1.2 Task 4: UI tests fake the context's sync/controller surfaces; the
 * real app services run over those fakes, so spies still see what the
 * services call. `withServices` adds them once per fake context.
 */
import { createServices } from '../../src/app/services';
import type { AppContext } from '../../src/ui/stores/app';

export function withServices<T>(ctx: T): T {
  if (!ctx || typeof ctx !== 'object') return ctx;
  const c = ctx as unknown as AppContext & { services?: unknown };
  if (!c.services) {
    if (!c.requestFlush) c.requestFlush = async () => {};
    c.services = createServices(c);
  }
  return ctx;
}
