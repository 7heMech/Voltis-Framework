import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown when a config value is present but fails validation:
 *
 *   - `encryption.default` names an algorithm that has no registered
 *     driver. With the v1 defaults every cipher always registers,
 *     so this only triggers when a custom framework-module
 *     subclass drops a driver from the registry.
 *   - `encryption.drivers['aes-256-cbc'].hmac` is set to a value
 *     outside the SHA-2 family.
 *   - Any other "key exists but value is wrong" condition.
 *
 * Distinct from `EncryptionConfigMissingError` (key absent) so
 * userland can branch — a missing key suggests "drop in the template
 * file", a present-but-wrong value suggests "fix the value you typed".
 */
export class EncryptionConfigInvalidError extends EncryptionError
{
    public static override readonly displayName: string = "EncryptionConfigInvalidError";

    public override readonly code = "encryption-config-invalid" as const;
    public readonly key: string;
    public readonly reason: string;

    public constructor(key: string, reason: string, options?: { cause?: unknown })
    {
        super(
            `Encryption config key '${key}' is invalid: ${reason}. ` +
            `Check 'config/encryption.ts' and adjust the value.`,
            options
        );
        this.name = "EncryptionConfigInvalidError";
        this.key = key;
        this.reason = reason;
    }
}
