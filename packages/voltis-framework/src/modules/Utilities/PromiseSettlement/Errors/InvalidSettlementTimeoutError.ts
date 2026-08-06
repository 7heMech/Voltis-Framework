/**
 * Thrown when a {@link PromiseSettlement} window is not a usable
 * duration. `setTimeout` would quietly coerce `NaN` or a negative delay
 * to zero — and clamp a beyond-32-bit delay to ~1ms — turning a
 * mistyped timeout into an instant "did not settle"; this surfaces the
 * programmer error instead.
 */
export class InvalidSettlementTimeoutError extends Error
{
    public static readonly displayName: string = "InvalidSettlementTimeoutError";

    public constructor(receivedTimeout: number)
    {
        super(
            `A settlement window must be a finite, non-negative number of milliseconds no larger than ` +
            `2147483647 (the runtime's 32-bit timer ceiling) — received ${receivedTimeout}.`
        );

        this.name = "InvalidSettlementTimeoutError";
    }
}
