import type { IsolationLevel } from "@voltis/modules/Database/Types/IsolationLevel";

/**
 * The RESOLVED per-transaction settings a dialect turns into its
 * begin recipe — what remains after the runner has validated the
 * per-call `TransactionOptions` and merged the configured defaults.
 * Module-internal: userland expresses intent through
 * `TransactionOptions`; this shape is the dialect's input and is
 * never exported from `main.ts`.
 *
 * `null` means "leave the session default untouched" — no mode
 * keyword on `BEGIN`, no per-transaction timeout statement. A timeout
 * of `0` is a real value (Postgres's "this timeout disabled") and
 * does emit its statement. With nothing requested the recipe is
 * exactly one bare `BEGIN`.
 */
export type TransactionBeginModes = {
    readonly isolation: IsolationLevel | null;
    readonly readOnly: boolean;
    readonly deferrable: boolean;
    readonly statementTimeoutMs: number | null;
    readonly lockTimeoutMs: number | null;
    readonly idleInTransactionTimeoutMs: number | null;
};
