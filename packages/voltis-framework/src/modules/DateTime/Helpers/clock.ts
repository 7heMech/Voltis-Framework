import { Clock } from "@voltis/modules/DateTime/Clock";

/**
 * Returns the currently bound `Clock` instance. Useful when a piece
 * of code needs to pass the framework's clock to another collaborator
 * without resolving it through the DI container.
 *
 * ```ts
 * import { clock } from "voltis/datetime";
 * const tickEvery = (callback) => setInterval(() => callback(clock().now()), 1_000);
 * ```
 */
export function clock(): Clock
{
    return Clock.current();
}
