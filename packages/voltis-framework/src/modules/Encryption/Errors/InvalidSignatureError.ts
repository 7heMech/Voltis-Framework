import { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown when a signed token's MAC fails to verify — the value, the
 * bound purpose, the bound AAD, or the MAC itself was altered since the
 * token was produced (or it was signed under a key this application no
 * longer holds).
 *
 * The signing counterpart of {@link TamperedPayloadError}. Like that
 * error, every verification-failure path emits the same bytes — there
 * is no per-attempt oracle distinguishing "wrong value" from "wrong
 * purpose" from "wrong AAD". `tryVerify` collapses it into
 * `Result.error`, which is how cookie reads treat a bad signature as
 * "absent" rather than surfacing a 500.
 */
export class InvalidSignatureError extends EncryptionError
{
    public static override readonly displayName: string = "InvalidSignatureError";

    public override readonly code = "encryption-invalid-signature" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Signed token failed verification. The value, its bound purpose / AAD, " +
            "or the signature was altered since signing — or it was signed under a key " +
            "this application no longer holds.",
            options
        );
        this.name = "InvalidSignatureError";
    }
}
