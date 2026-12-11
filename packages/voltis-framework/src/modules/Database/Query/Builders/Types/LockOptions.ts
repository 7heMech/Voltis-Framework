import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { TableReference } from "#voltis/modules/Database/Schema/TableReference";

/** The tables a lock narrows to (`for update of "users"`); every table must be one of the query's sources. */
type LockTargets = {
    readonly of?: readonly TableReference<string, ColumnDefinitions>[];
};

/**
 * What the four `lockFor*` methods take. `noWait` and `skipLocked`
 * are mutually exclusive — Postgres refuses the pair — so the type
 * admits one or the other, never both. What each does when a row is
 * already held: the default waits (bounded by the transaction's lock
 * and statement timeouts), `noWait` fails at once with
 * `LockNotAvailableError`, `skipLocked` leaves the held rows out.
 */
export type LockOptions =
    | (LockTargets & { readonly noWait?: never; readonly skipLocked?: never })
    | (LockTargets & { readonly noWait: true; readonly skipLocked?: never })
    | (LockTargets & { readonly skipLocked: true; readonly noWait?: never });
