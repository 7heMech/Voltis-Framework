/**
 * Thrown when a {@link PromiseSettlement} window is not a usable
 * duration. `setTimeout` would quietly coerce `NaN` or a negative delay
 * to zero, turning a mistyped timeout into an instant "did not settle"
 * — this surfaces the programmer error instead.
 */
export class InvalidSettlementTimeoutError extends Error
{
    public static readonly displayName: string = "InvalidSettlementTimeoutError";

    public constructor(receivedTimeout: number)
    {
        super(
            `A settlement window must be a finite, non-negative number of milliseconds — received ${receivedTimeout}.`
        );

        this.name = "InvalidSettlementTimeoutError";
    }
}
