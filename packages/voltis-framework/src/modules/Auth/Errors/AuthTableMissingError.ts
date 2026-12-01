import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown when a table the Auth module reads or writes does not exist:
 * on the first statement that needs it. That is the app's users table,
 * which is declared in its code and must be given to the database too,
 * or one of the tables auth keeps its links and codes in.
 */
export class AuthTableMissingError extends AuthError
{
    public static override readonly displayName: string = "AuthTableMissingError";

    public override readonly code = "auth-table-missing" as const;

    public readonly tableName: string;

    public constructor(tableName: string, options?: { cause?: unknown })
    {
        super(
            `The table '${tableName}', which auth reads and writes, does not exist. Run 'bun voltis auth:install-tables': ` +
            "it creates every table auth needs, and names the columns of your own that it leaves for you to add to the users table.",
            options
        );
        this.name = "AuthTableMissingError";
        this.tableName = tableName;
    }
}
