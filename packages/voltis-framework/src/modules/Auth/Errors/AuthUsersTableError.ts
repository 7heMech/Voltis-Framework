import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by `Auth.configure()` when the table it is given cannot be the
 * users table: it is not a table declaration, it lacks one of the
 * framework's columns, a column has another SQL type or nullability
 * than `userColumns()` gives it, the address is not unique, or the key
 * is not the kind `session.userIdType` names.
 *
 * TypeScript refuses most of these where the table is declared. This is
 * what a JavaScript caller, or a table passed through a cast, meets as
 * the app boots.
 */
export class AuthUsersTableError extends AuthError
{
    public static override readonly displayName: string = "AuthUsersTableError";

    public override readonly code = "auth-users-table" as const;

    /**
     * The column the problem is with, by its property name, or `null` when
     * it is with the table as a whole.
     */
    public readonly columnName: string | null;

    public constructor(columnName: string | null, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `The users table given to Auth.configure() cannot be used: ${problemDescription} ` +
            "Declare the table with `...userColumns()` from 'voltis/auth' spread into its columns.",
            options
        );
        this.name = "AuthUsersTableError";
        this.columnName = columnName;
    }
}
