import type { TransactionOptions } from "#voltis/modules/Database/Types/TransactionOptions";

/**
 * Options for `db().batch(...)`.
 *
 * `atomic` (omitted ≡ `true`) wraps the whole list in ONE transaction
 * — all-or-nothing — and the full {@link TransactionOptions} set
 * applies to it. A batch is pure statements with no callback to
 * re-run, so `retries` is ALWAYS safe here — the caveat that makes
 * callback retries opt-in does not exist for batches.
 *
 * `atomic: false` runs the list sequentially on one held connection
 * WITHOUT a transaction — for statements Postgres refuses inside one
 * (`create index concurrently`, `vacuum`, …) — stopping at the first
 * failure, with everything before it already applied. Combining it
 * with any transaction option is refused loudly: without a
 * transaction there is no span for the option to apply to.
 */
export type BatchOptions = TransactionOptions & {
    readonly atomic?: boolean;
};
