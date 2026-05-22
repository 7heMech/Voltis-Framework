import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown eagerly by `EncryptionFrameworkModule.register` when a
 * required `encryption.*` or `app.*` config key is absent from the
 * merged config tree at boot. Surfacing the problem at boot — with a
 * direct pointer at the missing file — beats a deferred crash on the
 * first `Lockbox.encrypt` call, because the boot trace makes the
 * cause obvious and the fix (drop in `config/encryption.ts` from the
 * create-voltis template) is mechanical.
 *
 * No framework-side fallback default is registered for these keys
 * deliberately. Encryption is reached from every authenticated code
 * path in a real app, and silently picking a "reasonable" default
 * cipher would mask a missing config file — the app would keep
 * working but produce payloads under a cipher the developer never
 * chose. Failing loud keeps the contract honest.
 */
export class EncryptionConfigMissingError extends EncryptionError
{
    public static override readonly displayName: string = "EncryptionConfigMissingError";

    public override readonly code = "encryption-config-missing" as const;
    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Encryption config key '${missingKey}' is not set. ` +
            `The Encryption module needs both a 'config/encryption.ts' file and ` +
            `'key' / 'previousKeys' fields on 'config/app.ts' in your app. ` +
            `Copy the templates at 'packages/create-voltis/template/config/encryption.ts' ` +
            `and the app.ts encryption fields into your app's 'config/' directory ` +
            `and reboot.`,
            options
        );
        this.name = "EncryptionConfigMissingError";
        this.missingKey = missingKey;
    }
}
