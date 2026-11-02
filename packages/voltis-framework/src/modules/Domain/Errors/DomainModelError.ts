/**
 * The base for the domain module's own mechanism errors: something the
 * domain layer could not do, as opposed to a business rule the domain
 * refused. Business rules extend `DomainException` from
 * `voltis/exceptions`; these extend `Error`.
 *
 * Abstract, with an abstract `code`, so every subclass commits to a
 * stable machine-readable identifier. Catch the whole family with
 * `{ exceptions: [DomainModelError], handler }`.
 */
export abstract class DomainModelError extends Error
{
    public static readonly displayName: string = "DomainModelError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "DomainModelError";
    }
}
