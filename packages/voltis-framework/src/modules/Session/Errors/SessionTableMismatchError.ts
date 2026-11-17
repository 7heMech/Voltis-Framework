import { SessionError } from "@voltis/modules/Session/Errors/SessionError";

/**
 * Thrown when a table with the session table's name has another shape:
 * it lacks columns the session writes, or its `user_id` column is not of
 * the type `session.userIdType` asks for. Nothing is changed, since
 * `create table if not exists` would silently keep such a table.
 */
export class SessionTableMismatchError extends SessionError
{
    public static override readonly displayName: string = "SessionTableMismatchError";

    public override readonly code = "session-table-mismatch" as const;

    public readonly tableName: string;

    public readonly missingColumns: readonly string[];

    /** The type the table's `user_id` column has, or `null` when the column is missing. */
    public readonly userIdColumnType: string | null;

    public constructor(
        tableName: string,
        missingColumns: readonly string[],
        userIdColumnType: string | null,
        expectedUserIdColumnType: string,
        options?: { cause?: unknown }
    )
    {
        super(
            SessionTableMismatchError.describe(tableName, missingColumns, userIdColumnType, expectedUserIdColumnType),
            options
        );
        this.name = "SessionTableMismatchError";
        this.tableName = tableName;
        this.missingColumns = missingColumns;
        this.userIdColumnType = userIdColumnType;
    }

    private static describe(
        tableName: string,
        missingColumns: readonly string[],
        userIdColumnType: string | null,
        expectedUserIdColumnType: string
    ): string
    {
        const closing =
            " Nothing was changed. Give the session another table with the setting session.table, " +
            "or drop this one and run 'bun voltis session:install-table' again, which signs every visitor out.";

        if (missingColumns.length > 0)
        {
            return (
                `A table named '${tableName}' exists but is not the session's: it lacks the columns ` +
                `${missingColumns.join(", ")}.${closing}`
            );
        }

        return (
            `The session table '${tableName}' has a user_id column of type '${String(userIdColumnType)}', ` +
            `but session.userIdType asks for '${expectedUserIdColumnType}'. Change the setting to match the table, ` +
            `or install the table again.${closing}`
        );
    }
}
