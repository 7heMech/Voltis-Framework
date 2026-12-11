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
 * **The message names files, not remediation paths.** The previous
 * shape pointed at `packages/create-voltis/template/config/encryption.ts`,
 * which only exists inside this monorepo and is invisible to anyone
 * running an app installed via `bun create voltis` (the templates
 * are materialised into the app's own `config/` directory at create
 * time, with no monorepo path on disk). Pointing at it was actively
 * misleading. Until the framework has a published docs URL to
 * direct operators to, the message stops at naming the missing key
 * and the userland file that should carry it — operators with
 * `config/encryption.ts` and `config/app.ts` in their app can find
 * the answer by inspecting those files or the example app; nothing
 * useful is gained by inventing a path that doesn't exist for them.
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
            `The Encryption module reads from two userland files: ` +
            `'config/encryption.ts' (the 'encryption.*' namespace) and ` +
            `'config/app.ts' (the 'key' and 'previousKeys' fields). ` +
            `Add the missing key to whichever file owns its namespace and reboot.`,
            options
        );
        this.name = "EncryptionConfigMissingError";
        this.missingKey = missingKey;
    }
}
