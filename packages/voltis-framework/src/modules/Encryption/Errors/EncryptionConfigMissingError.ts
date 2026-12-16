import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown eagerly by `EncryptionFrameworkModule.register` when a
 * required `encryption.*` or `app.*` config key is absent from the
 * merged config tree at boot. Surfacing the problem at boot — with
 * a clear name for the missing key and which userland file should
 * carry it — beats a deferred crash on the first `Lockbox.encrypt`
 * call, because the boot trace makes the cause obvious.
 *
 * No framework-side fallback default is registered for these keys
 * deliberately. Encryption is reached from every authenticated code
 * path in a real app, and silently picking a "reasonable" default
 * cipher would mask a missing config file — the app would keep
 * working but produce payloads under a cipher the developer never
 * chose. Failing loud keeps the contract honest.
 *
 * The module reads two files, `config/encryption.ts` and
 * `config/app.ts`, so the message says where to find the complete
 * copy of the one that holds the missing key.
 */
export class EncryptionConfigMissingError extends EncryptionError
{
    public static override readonly displayName: string = "EncryptionConfigMissingError";

    private static readonly APP_NAMESPACE_PREFIX: string = "app.";

    public override readonly code = "encryption-config-missing" as const;
    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Encryption config key '${missingKey}' is not set. ` +
            `The Encryption module reads from two userland files: ` +
            `'config/encryption.ts' (the 'encryption.*' namespace) and ` +
            `'config/app.ts' (the 'key' and 'previousKeys' fields). ` +
            StarterConfigFile.whereToFind(EncryptionConfigMissingError.fileHolding(missingKey)),
            options
        );
        this.name = "EncryptionConfigMissingError";
        this.missingKey = missingKey;
    }

    /** The name of the config file a key of the module belongs in, inside the `config/` folder. */
    private static fileHolding(missingKey: string): string
    {
        return missingKey.startsWith(EncryptionConfigMissingError.APP_NAMESPACE_PREFIX) ? "app.ts" : "encryption.ts";
    }
}
