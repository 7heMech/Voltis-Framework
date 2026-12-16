import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown eagerly by `DatabaseFrameworkModule.register` when a
 * `database.*` value is PRESENT but structurally wrong — an unknown
 * driver string, a `default` naming no configured connection, an
 * empty read/write side, a malformed `ssl` block, a pool number
 * outside its honest domain. The sibling of
 * `DatabaseConfigMissingError`, which covers absence; this class
 * covers presence with the wrong shape, so neither error ever lies
 * about what actually went wrong.
 *
 * Failing at boot — with the offending key path in the message —
 * beats the same mistake surfacing at first query time as an opaque
 * failure deep inside a driver.
 */
export class DatabaseConfigInvalidError extends DatabaseError
{
    public static override readonly displayName: string = "DatabaseConfigInvalidError";

    public override readonly code = "database-config-invalid" as const;
    public readonly configKeyPath: string;

    public constructor(configKeyPath: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `Database config value '${configKeyPath}' is invalid: ${problemDescription} ` +
            `Fix it in your app's 'config/database.ts' and reboot.`,
            options
        );
        this.name = "DatabaseConfigInvalidError";
        this.configKeyPath = configKeyPath;
    }
}
