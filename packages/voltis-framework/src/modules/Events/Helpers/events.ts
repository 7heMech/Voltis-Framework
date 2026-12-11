import type { EventDispatcher } from "#voltis/modules/Events/EventDispatcher";
import { getGlobalEventDispatcher } from "#voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";

/**
 * Returns the application's `EventDispatcher`. Pairs with `log()`,
 * `hash()` and `config()` as a function-style accessor that reads well
 * inside an expression:
 *
 *   ```ts
 *   await events().dispatch(new PasswordChangedEvent(userId));
 *   ```
 *
 * Functionally equivalent to `Events.current()`. Code the container
 * builds injects `EventDispatcher` instead; this helper is for route
 * closures and glue code with no constructor to inject through.
 */
export function events(): EventDispatcher
{
    return getGlobalEventDispatcher();
}
