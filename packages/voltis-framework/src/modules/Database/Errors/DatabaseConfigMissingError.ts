import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown eagerly by `DatabaseFrameworkModule.register` when a required
 * `database.*` config key is absent from the merged config tree at
 * boot.
 *
 * Mirrors the `HashingConfigMissingError` pattern: surfacing the
 * problem at boot — with a clear pointer to the missing file — beats a
 * deferred crash on the first `db()` call, because the boot trace
 * makes the cause immediately visible and the fix (drop in
 * `config/database.ts` from the create-voltis template) is mechanical.
 *
 * No framework-side fallback default is registered for these keys
 * deliberately. An app that genuinely uses no database still declares
 * that explicitly (`default: null`) — a hardcoded stand-in for the
 * missing file would mask it and let a half-configured app boot as if
 * configured. Failing loud keeps the contract honest.
 */
export class DatabaseConfigMissingError extends DatabaseError
{
    public static override readonly displayName: string = "DatabaseConfigMissingError";

    public override readonly code = "database-config-missing" as const;
    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Database config key '${missingKey}' is not set. ` +
            `The Database module needs a 'config/database.ts' file in your app, ` +
            `exporting the connection map (or 'default: null' for an app with no ` +
            `database). Copy the template at ` +
            `'packages/create-voltis/template/config/database.ts' into your app's ` +
            `'config/' directory and reboot.`,
            options
        );
        this.name = "DatabaseConfigMissingError";
        this.missingKey = missingKey;
    }
}
