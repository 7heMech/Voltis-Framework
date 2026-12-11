import { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown when a signed token is structurally malformed — the wrong
 * number of segments, an unrecognised scheme prefix, a `kid` of the
 * wrong length, or a value / MAC segment that is not valid base64url.
 *
 * Distinct from {@link InvalidSignatureError}: this fires during
 * structural decode, *before* any key derivation or MAC comparison.
 * A token that parses cleanly but whose MAC does not verify raises
 * `InvalidSignatureError` instead. Both extend {@link EncryptionError},
 * so `tryVerify` collapses either into `Result.error` — a server never
 * leaks to an attacker which of the two fired.
 */
export class InvalidSignedTokenError extends EncryptionError
{
    public static override readonly displayName: string = "InvalidSignedTokenError";

    public override readonly code = "encryption-invalid-signed-token" as const;
    public readonly reason: string;

    public constructor(reason: string, options?: { cause?: unknown })
    {
        super(`Signed token is malformed: ${reason}.`, options);
        this.name = "InvalidSignedTokenError";
        this.reason = reason;
    }
}
