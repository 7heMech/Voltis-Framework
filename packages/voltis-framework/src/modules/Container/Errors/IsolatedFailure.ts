/**
 * A failure the framework caught where it had no caller to throw to, and
 * reported to the runtime with `reportError()`: a listener that threw while
 * a request scope was being disposed. The failure that was caught is its
 * `cause`.
 *
 * The runtime delivers what `reportError()` is given as an uncaught
 * exception, which ends a served process. This wrapper says the failure has
 * already been contained, so the framework's uncaught-failure guard logs it
 * and lets the process continue. Where no guard is bound, such as in a
 * one-shot command or under the test runner, the runtime's own handling
 * applies.
 *
 * The mark is a registered symbol, never the class's identity: a bundle and
 * a copy of the framework it imports each hold a class of their own, and
 * both must read the same mark.
 */
export class IsolatedFailure extends Error
{
    public static readonly displayName: string = "IsolatedFailure";

    private static readonly MARK: symbol = Symbol.for("voltis.framework.IsolatedFailure.mark");

    public constructor(whatFailed: string, options: { readonly cause: unknown })
    {
        super(whatFailed, { cause: options.cause });
        this.name = "IsolatedFailure";

        // Not enumerable, so nothing that writes an error's own properties
        // writes the mark.
        Object.defineProperty(this, IsolatedFailure.MARK, { value: true, enumerable: false });
    }

    /** Whether `thrown` is a failure the framework had already contained when it reported it. */
    public static isIsolatedFailure(thrown: unknown): boolean
    {
        if (typeof thrown !== "object" || thrown === null)
        {
            return false;
        }

        try
        {
            return Reflect.get(thrown, IsolatedFailure.MARK) === true;
        }
        catch
        {
            // A value that cannot be read, such as a revoked proxy, carries
            // no mark the framework put there.
            return false;
        }
    }
}
