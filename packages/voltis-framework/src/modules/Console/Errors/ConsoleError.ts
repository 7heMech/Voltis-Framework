/**
 * Module-level base for every error thrown from `voltis/console`.
 *
 * Userland catches the entire family with a single
 * `{ exceptions: [ConsoleError], handler: ... }` registration on the
 * `ConsoleKernel` — prototype-chain dispatch matches every subclass
 * automatically.
 *
 * `ConsoleError` extends `Error` directly — not `DomainException` or
 * `AppException`. Every failure surfaced by this module is a library /
 * mechanism failure (a config key is missing, a signature is declared
 * incorrectly, a command name cannot be resolved), not a business
 * invariant or an application coordination concern. See the three-way
 * taxonomy in `voltis-result-usage.md` Hard rule 1.
 *
 * The class is `abstract` and declares an `abstract readonly code`
 * string so every subclass commits to a stable machine-readable
 * identifier. Catch sites typed as `ConsoleError` can read `.code`
 * directly with no type assertion.
 */
export abstract class ConsoleError extends Error
{
    public static readonly displayName: string = "ConsoleError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "ConsoleError";
    }
}
