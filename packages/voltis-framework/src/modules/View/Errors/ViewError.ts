/**
 * The base for the View module's errors: something the view layer could
 * not do, such as compile a template, render a value or reach a helper.
 * They extend `Error`, not an exception family: each is a mechanism
 * failure, almost always a mistake in a view's own code, not a business
 * rule.
 *
 * Abstract, with an abstract `code`, so every subclass commits to a stable
 * machine-readable identifier. Catch the whole family with
 * `{ exceptions: [ViewError], handler }`.
 */
export abstract class ViewError extends Error
{
    public static readonly displayName: string = "ViewError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "ViewError";
    }
}
