/**
 * Thrown at boot when the `http.requestId` block of `config/http.ts` is
 * present but cannot be read: the block is not an object, one of its
 * values is not `true` or `false`, or it holds a key the block does not
 * have. A value such as the text `"false"` is refused rather than read as
 * on or as off, and a mistyped key is refused rather than ignored.
 *
 * Extends `Error` directly, as a configuration failure, and carries a
 * stable `code`.
 */
export class InvalidRequestIdConfigError extends Error
{
    public static readonly displayName: string = "InvalidRequestIdConfigError";

    public readonly code = "http-invalid-request-id-config" as const;

    public constructor(problem: string, options?: { cause?: unknown })
    {
        super(`The 'http.requestId' config block is not valid: ${problem}`, options as ErrorOptions | undefined);
        this.name = "InvalidRequestIdConfigError";
    }
}
