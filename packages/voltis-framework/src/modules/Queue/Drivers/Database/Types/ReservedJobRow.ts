/**
 * What a reservation hands back, every field `unknown` because a row comes
 * from outside the process. Times arrive as epoch milliseconds in text, or
 * `null` for a time that is not finite, and `waitMs` as digits, so nothing here
 * can fail to decode.
 */
export type ReservedJobRow = {
    readonly id: unknown;
    readonly queue: unknown;
    readonly kind: unknown;
    readonly job: unknown;
    readonly payload: unknown;
    readonly attempts: unknown;
    readonly maxAttempts: unknown;
    readonly timeoutMs: unknown;
    readonly backoff: unknown;
    readonly onLeaseLost: unknown;
    readonly runOnce: unknown;
    readonly waitMs: unknown;
    readonly lastError: unknown;
    readonly previousOwner: unknown;
    readonly hasStarted: unknown;
    readonly availableAtMs: unknown;
    readonly createdAtMs: unknown;
};
