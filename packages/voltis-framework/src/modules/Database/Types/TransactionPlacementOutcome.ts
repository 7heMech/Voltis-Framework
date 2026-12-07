import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { TransactionPlacedWork } from "@voltis/modules/Database/Types/TransactionPlacedWork";

/**
 * Where work that must stand or fall with the transactions around it can go
 * right now, every outcome named:
 *
 * - `none`: no live transaction runs around the calling code.
 * - `joinable`: the connection asked about holds the only live transaction,
 *   and a write on that connection can go into it. `queueHook()` queues what
 *   must follow that write on the same transaction, so it runs once the
 *   COMMIT stands and a rollback drops it with the write.
 * - `after-commit`: another live transaction runs around the call, or the
 *   connection's own cannot take a write. `queueHook()` queues the work on
 *   the innermost one, so its rollback drops the work with it.
 *
 * `queueHook()` is told what it is holding, so that a refusal of it, from
 * a transaction that settled or a savepoint scope that ended, names that
 * work.
 * - `settled`: a transaction the calling code runs in has settled, so this
 *   is work that transaction left running, even when it has since opened a
 *   transaction of its own.
 * - `manual-handle-open`: a `beginTransaction()` handle is open somewhere in
 *   the request. A handle is not ambient, so nothing can tell whether the
 *   calling code is part of it.
 */
export type TransactionPlacementOutcome =
    | { readonly outcome: "none" }
    | { readonly outcome: "joinable"; readonly queueHook: (hook: TransactionHook, heldWork: TransactionPlacedWork) => void }
    | { readonly outcome: "after-commit"; readonly queueHook: (hook: TransactionHook, heldWork: TransactionPlacedWork) => void }
    | { readonly outcome: "settled"; readonly connectionName: string; readonly settledOutcome: "committed" | "rolled back" }
    | { readonly outcome: "manual-handle-open" };
