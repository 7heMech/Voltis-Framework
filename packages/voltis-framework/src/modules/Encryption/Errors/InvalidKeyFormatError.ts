import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown when a key value (APP_KEY or an entry of APP_PREVIOUS_KEYS)
 * is present but cannot be parsed into a 32-byte root secret. Three
 * common reasons:
 *
 *   - Missing the `"base64:"` prefix. The prefix is mandatory and
 *     namespaced specifically so future encoding variants can be
 *     added without breaking existing keys.
 *   - The base64 portion fails to decode (illegal characters,
 *     truncation).
 *   - The decoded length is not exactly 32 bytes (256 bits).
 *
 * Carries the reason as a stable short string so consumers can branch
 * on the specific failure if needed. Does NOT carry the offending key
 * value — that would log secret material on any handler that prints
 * the error.
 */
export class InvalidKeyFormatError extends EncryptionError
{
    public static override readonly displayName: string = "InvalidKeyFormatError";

    public override readonly code = "encryption-invalid-key-format" as const;
    public readonly reason: string;

    public constructor(reason: string, options?: { cause?: unknown })
    {
        super(
            `Encryption key could not be parsed: ${reason}. ` +
            `Keys must use the format 'base64:<44-character-base64>' and decode to ` +
            `exactly 32 bytes. Re-generate with: ` +
            `\`bun -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"\`.`,
            options
        );
        this.name = "InvalidKeyFormatError";
        this.reason = reason;
    }
}
