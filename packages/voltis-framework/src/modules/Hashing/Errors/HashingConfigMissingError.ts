import { HashingError } from "#voltis/modules/Hashing/Errors/HashingError";

/**
 * Thrown eagerly by `HashingFrameworkModule.register` when a required
 * `hashing.*` config key is absent from the merged config tree at boot.
 *
 * Mirrors the `DateTimeConfigMissingError` pattern: surfacing the
 * problem at boot — with a clear pointer to the missing file — beats
 * a deferred crash on the first `Hash.make` call, because the boot
 * trace makes the cause immediately visible and the fix (drop in
 * `config/hashing.ts` from the create-voltis template) is mechanical.
 *
 * No framework-side fallback default is registered for these keys
 * deliberately. Password hashing is reached from every authenticated
 * code path in a real app, and silently picking a "reasonable" Argon2
 * default would mask a missing config file — the app would keep
 * working but produce hashes the developer never chose. Failing loud
 * keeps the contract honest.
 */
export class HashingConfigMissingError extends HashingError
{
    public static override readonly displayName: string = "HashingConfigMissingError";

    public override readonly code = "hashing-config-missing" as const;
    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Hashing config key '${missingKey}' is not set. ` +
            `The Hashing module needs a 'config/hashing.ts' file in your app, ` +
            `exporting an object with the canonical defaults. Copy the template at ` +
            `'packages/create-voltis/template/config/hashing.ts' into your app's ` +
            `'config/' directory and reboot.`,
            options
        );
        this.name = "HashingConfigMissingError";
        this.missingKey = missingKey;
    }
}
