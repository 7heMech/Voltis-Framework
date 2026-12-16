import { Clock } from "#voltis/modules/DateTime/Clock";
import type { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * Returns the current moment on the global UTC timeline via the
 * framework's bound `Clock`. Equivalent to `Clock.now()`; provided
 * as a function for ergonomic destructured imports:
 *
 * ```ts
 * import { now } from "voltis/datetime";
 * const startedAt = now();
 * ```
 */
export function now(): Instant
{
    return Clock.now();
}
