/**
 * Module-level base for every error thrown from `voltis/datetime`.
 *
 * Userland catches the entire family with a single
 * `{ exceptions: [DateTimeError], handler: ... }` registration —
 * prototype-chain dispatch matches every subclass automatically.
 *
 * `DateTimeError` extends `Error` directly (not `DomainException` or
 * `AppException`) because every error in this family is a library /
 * mechanism failure — a parser couldn't parse, a zone was unknown, a
 * required config key was missing — not a business or application
 * coordination concern. See `voltis-result-usage.md` Hard rule 1 for
 * the three-way taxonomy.
 *
 * The class is `abstract` and declares an `abstract readonly code:
 * string` so every subclass *must* commit to a stable machine-readable
 * identifier. Catch sites typed as `DateTimeError` can read `.code`
 * directly — no `as` assertion required — and a future subclass that
 * forgets to declare `code` fails to compile rather than shipping a
 * silent `undefined`.
 */
export abstract class DateTimeError extends Error
{
    public static readonly displayName: string = "DateTimeError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "DateTimeError";
    }
}
