/**
 * Which one-shot framework seam of `EventDispatcher` was called again:
 *
 * - `registration-already-opened`: `openRegistration()`, which the
 *   kernel calls once per boot to run the modules' `events()` hooks.
 * - `unit-of-work-already-connected`: `connectUnitOfWork()`, which the
 *   Database module calls once per boot.
 * - `queued-delivery-already-connected`: `connectQueuedDelivery()`,
 *   which the Queue module calls once per boot.
 */
export type EventDispatcherWiringReason =
    | "registration-already-opened"
    | "unit-of-work-already-connected"
    | "queued-delivery-already-connected";
