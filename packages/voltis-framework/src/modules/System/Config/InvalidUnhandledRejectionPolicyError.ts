/**
 * Thrown at boot when `app.unhandledRejections` is set to anything but
 * `'log'` or `'exit'`. An absent setting is fine: the framework's default,
 * `'log'`, applies.
 */
export class InvalidUnhandledRejectionPolicyError extends Error
{
    public static readonly displayName: string = "InvalidUnhandledRejectionPolicyError";

    public constructor(receivedValue: unknown)
    {
        const received = typeof receivedValue === "string" ? `'${receivedValue}'` : String(receivedValue);

        super(`'app.unhandledRejections' must be 'log' or 'exit'; received ${received}. Fix the value in config/app.ts.`);
        this.name = "InvalidUnhandledRejectionPolicyError";
    }
}
