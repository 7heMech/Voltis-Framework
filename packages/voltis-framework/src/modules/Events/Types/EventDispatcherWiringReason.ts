/**
 * Which framework seam of `EventDispatcher` was called when it may no
 * longer be. The first three are one-shot seams called a second time:
 *
 * - `registration-already-opened`: `openRegistration()`, which the
 *   kernel calls once per boot to run the modules' `events()` hooks.
 * - `unit-of-work-already-connected`: `connectUnitOfWork()`, which the
 *   Database module calls once per boot.
 * - `queued-delivery-already-connected`: `connectQueuedDelivery()`,
 *   which the Queue module calls once per boot.
 * - `framework-events-closed`: `connectFrameworkEvents()`, which a
 *   framework module calls in its `register()`, called after the boot
 *   closed it, which it does before any application code loads.
 */
export type EventDispatcherWiringReason =
    | "registration-already-opened"
    | "unit-of-work-already-connected"
    | "queued-delivery-already-connected"
    | "framework-events-closed";
