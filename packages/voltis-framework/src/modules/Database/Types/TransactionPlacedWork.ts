/**
 * What `TransactionPlacement` holds for a COMMIT, named so that a
 * refusal says what was being held:
 *
 * - `queue push`: a job, or a delivery to a queued listener, that must
 *   exist only if the transactions around its push stand.
 * - `after-commit work`: what another framework module does once a
 *   write it made inside the transaction stands, such as dispatching
 *   the event for a user it inserted.
 */
export type TransactionPlacedWork = "queue push" | "after-commit work";
