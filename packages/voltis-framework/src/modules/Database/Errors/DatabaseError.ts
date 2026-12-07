/**
 * Module-level base for every error thrown from `voltis/database`.
 *
 * Userland catches the entire family with a single
 * `{ exceptions: [DatabaseError], handler: ... }` registration on the
 * `HttpKernel` — prototype-chain dispatch matches every subclass
 * automatically. These are infrastructure / mechanism failures (a
 * connection could not be established, a pool is exhausted, a
 * statement failed to compile or execute), so `DatabaseError` extends
 * `Error` directly — not `DomainException` or `AppException`. See the
 * three-way taxonomy in `voltis-result-usage.md` Hard rule 1.
 *
 * Redaction is a family-wide invariant: messages may carry SQL
 * text and parameter *counts*, never parameter *values* — those carry
 * PII, tokens, and passwords. The original driver error stays attached
 * as `cause` deliberately (visible and useful for debugging), but its
 * log details are limited to its codes (`ErrorLogDetails`), so a log
 * writes its name, message, stack and codes and never the fields that
 * repeat a row's values (`detail`, `hint`, `where`).
 *
 * The class is `abstract` and declares an `abstract readonly code`
 * string so every subclass commits to a stable machine-readable
 * identifier. Catch sites typed as `DatabaseError` can read `.code`
 * directly with no type assertion — and a future subclass that forgets
 * to declare `code` fails to compile rather than shipping `undefined`.
 */
export abstract class DatabaseError extends Error
{
    public static readonly displayName: string = "DatabaseError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "DatabaseError";
    }
}
