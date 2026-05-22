import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown when an envelope's `kid` does not match the current
 * APP_KEY's kid or any APP_PREVIOUS_KEYS entry. Means the data was
 * encrypted under a key that this runtime does not have access to —
 * either because the key was rotated out of the previous-keys list
 * prematurely, or because the data came from a different app
 * altogether (kid collisions across unrelated APP_KEYs are
 * vanishingly unlikely at 24 bits of fingerprint, but possible).
 *
 * Distinct from `TamperedPayloadError`: kid mismatch is "we don't
 * have the key to even try", while a tampered-payload failure means
 * "we tried the key and the auth tag rejected it". Callers can
 * branch — a kid-not-found result might be safely converted into a
 * "this token is stale, force re-login" path, while a tampered
 * payload should alert security.
 */
export class KeyNotFoundError extends EncryptionError
{
    public static override readonly displayName: string = "KeyNotFoundError";

    public override readonly code = "encryption-key-not-found" as const;
    public readonly kid: string;

    public constructor(kid: string, options?: { cause?: unknown })
    {
        super(
            `No known encryption key matches the kid '${kid}' embedded in this payload. ` +
            `The data was encrypted under a key not present in APP_KEY or APP_PREVIOUS_KEYS. ` +
            `If this is data you expect to decrypt, add the producing key to APP_PREVIOUS_KEYS ` +
            `and restart.`,
            options
        );
        this.name = "KeyNotFoundError";
        this.kid = kid;
    }
}
