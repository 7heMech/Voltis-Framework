/**
 * Module-level base for every error thrown from `voltis/pagination`.
 *
 * Userland catches the entire family with a single
 * `{ exceptions: [PaginationError], handler: ... }` registration —
 * prototype-chain dispatch matches every subclass automatically.
 *
 * `PaginationError` extends `Error` directly (not `DomainException` or
 * `AppException`) because every error in this family is a library /
 * mechanism failure — a config value outside its domain, a page built
 * from fields that cannot form one, an option at a call site outside
 * its domain — not a business or application coordination concern.
 * See `voltis-result-usage.md` Hard rule 1 for the three-way taxonomy.
 *
 * The class is `abstract` and declares an `abstract readonly code:
 * string` so every subclass *must* commit to a stable machine-readable
 * identifier. Catch sites typed as `PaginationError` can read `.code`
 * directly — no `as` assertion required — and a future subclass that
 * forgets to declare `code` fails to compile rather than shipping a
 * silent `undefined`.
 */
export abstract class PaginationError extends Error
{
    public static readonly displayName: string = "PaginationError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "PaginationError";
    }
}
