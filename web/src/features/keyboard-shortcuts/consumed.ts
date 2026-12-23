/**
 * Window keydown listeners run in registration order, so `defaultPrevented`
 * alone cannot let a later-registered contextual handler (drawing nudge) win
 * over an earlier, more general one (replay step). Handlers that consume a key
 * mark the event; deferred shortcuts check the mark after dispatch finishes.
 */
const handled = new WeakSet<Event>();

export function markShortcutHandled(event: Event): void {
  handled.add(event);
}

export function wasShortcutHandled(event: Event): boolean {
  return handled.has(event);
}
