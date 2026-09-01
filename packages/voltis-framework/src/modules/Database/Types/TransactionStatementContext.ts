import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";

/**
 * What `TransactionSession.executeStatement` needs to know about one
 * statement beyond its compiled form — the redaction-safe log fields,
 * the guard mode, and the bookkeeping flags. Module-internal: built
 * by the transaction handle, the runner, and the connection layer's
 * ambient path; never exported from `main.ts`.
 */
export type TransactionStatementContext = {
    /**
     * What the slow-query and pin-override logs may print — the
     * statement text for bound statements, the withheld-text
     * substitute for `unsafeRaw` (its text IS its values).
     */
    readonly sqlForLog: string;

    readonly parameterCount: number;

    /**
     * The explicit pin this ambient join overrode, or `null` when no
     * pin was overridden — drives the warn-once pin-override report.
     */
    readonly overriddenPinnedSide: ConnectionSide | null;

    /**
     * `"guarded"` refuses aborted and settled sessions alike — every
     * user, ambient, and scope-entry statement. `"recovery"` bypasses
     * only the aborted guard, because `ROLLBACK TO SAVEPOINT` (and
     * the `RELEASE` after it) is exactly the statement Postgres
     * permits — and recovery requires — in the aborted state.
     * Runner-only.
     */
    readonly guard: "guarded" | "recovery";

    /**
     * Control statements (the savepoint trio) do not count toward the
     * span's statement total — the settle log reports the work run
     * inside the transaction, not the scaffolding around it.
     */
    readonly countsTowardStatementTotal: boolean;
};
