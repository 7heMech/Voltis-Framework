import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown when a table the Auth module reads or writes does not exist:
 * on the first statement that needs it. The users table is the app's
 * own, declared in its code, and the database must be given it too.
 */
export class AuthTableMissingError extends AuthError
{
    public static override readonly displayName: string = "AuthTableMissingError";

    public override readonly code = "auth-table-missing" as const;

    public readonly tableName: string;

    public constructor(tableName: string, options?: { cause?: unknown })
    {
        super(
            `The table '${tableName}', which auth reads and writes, does not exist. Create it with ` +
            "'bun voltis auth:install-tables', then add the columns of your own that the table's declaration names.",
            options
        );
        this.name = "AuthTableMissingError";
        this.tableName = tableName;
    }
}
