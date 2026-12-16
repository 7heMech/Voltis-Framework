import { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown at boot when `APP_KEY` is absent or empty.
 *
 * APP_KEY is mandatory in every environment — there is no dev
 * fallback and no transient process-generated key, by deliberate
 * design (decided with the framework user). A missing APP_KEY means
 * encryption cannot function; failing loud at boot is the correct
 * posture for any app that ships encrypted data.
 *
 * Distinct from `InvalidKeyFormatError` — `EncryptionKeyMissingError`
 * means "the slot is empty"; `InvalidKeyFormatError` means "the slot
 * is filled but the value doesn't parse".
 */
export class EncryptionKeyMissingError extends EncryptionError
{
    public static override readonly displayName: string = "EncryptionKeyMissingError";

    public override readonly code = "encryption-key-missing" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            `APP_KEY is not set. The Encryption module requires APP_KEY in every ` +
            `environment — there is no dev fallback. Generate a key with: ` +
            `\`bun -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"\` ` +
            `and add it to your '.env' as 'APP_KEY=base64:...'. ` +
            `Once the CLI module lands, \`voltis key:generate\` will do this for you.`,
            options
        );
        this.name = "EncryptionKeyMissingError";
    }
}
