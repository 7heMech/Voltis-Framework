import { HashingError } from "#voltis/modules/Hashing/Errors/HashingError";

/**
 * Thrown when a `DigestEncoding` value supplied at runtime (typically
 * sourced from config, env, or a user-facing API) is not one of the
 * three accepted values.
 *
 * TypeScript's `DigestEncoding` union catches this at compile time for
 * static callers, but values coming through `config('hashing.*')`
 * arrive as plain strings — so the runtime check happens at the
 * boundary where untyped config meets the typed Hasher API.
 */
export class InvalidEncodingError extends HashingError
{
    public static override readonly displayName: string = "InvalidEncodingError";

    public override readonly code = "hashing-invalid-encoding" as const;
    public readonly encoding: string;

    public constructor(encoding: string, options?: { cause?: unknown })
    {
        super(
            `Encoding '${encoding}' is not a supported digest encoding. ` +
            `Use one of: 'hex', 'base64', 'base64url'.`,
            options
        );
        this.name = "InvalidEncodingError";
        this.encoding = encoding;
    }
}
