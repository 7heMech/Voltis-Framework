/**
 * Module-level base for every error thrown from `voltis/hashing`.
 *
 * Userland catches the entire family with a single
 * `{ exceptions: [HashingError], handler: ... }` registration on the
 * `HttpKernel` — prototype-chain dispatch matches every subclass
 * automatically. The HTTP layer translates these into a 500 response
 * by default (they are infrastructure failures, not validation), and
 * the same family is the natural catch-point for non-HTTP channels
 * (jobs, CLI) once those land.
 *
 * `HashingError` extends `Error` directly — not `DomainException` or
 * `AppException`. Every failure surfaced by this module is a library /
 * mechanism failure (an algorithm is unsupported, a hash is malformed,
 * a config key is missing, calibration could not converge), not a
 * business invariant or an application coordination concern. See the
 * three-way taxonomy in `voltis-result-usage.md` Hard rule 1.
 *
 * The class is `abstract` and declares an `abstract readonly code`
 * string so every subclass commits to a stable machine-readable
 * identifier. Catch sites typed as `HashingError` can read `.code`
 * directly with no type assertion — and a future subclass that forgets
 * to declare `code` fails to compile rather than shipping `undefined`.
 */
export abstract class HashingError extends Error
{
    public static readonly displayName: string = "HashingError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "HashingError";
    }
}
