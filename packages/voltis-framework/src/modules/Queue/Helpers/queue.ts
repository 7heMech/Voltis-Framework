import { getGlobalQueueManager } from "@voltis/modules/Queue/Internal/GlobalQueueManagerAccessor";
import type { QueueManager } from "@voltis/modules/Queue/QueueManager";

/**
 * Returns the application's `QueueManager`. Pairs with `log()`, `hash()` and
 * `events()` as a function-style accessor that reads well inside an
 * expression:
 *
 *   ```ts
 *   await queue().push(ProcessScratchpadJob, { scratchpadId: id });
 *   ```
 *
 * Functionally equivalent to `Queue.current()`. A class with a base offers
 * `this.queue()`, and code the container builds can inject `QueueManager`;
 * this helper is for route closures and glue code with neither.
 */
export function queue(): QueueManager
{
    return getGlobalQueueManager();
}
