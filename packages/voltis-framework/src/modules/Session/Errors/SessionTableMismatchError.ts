import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { UnusableTableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import { UnusableTableMessage } from "@voltis/modules/Database/Schema/Inspection/UnusableTableMessage";
import { SessionSchemaSql } from "@voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionError } from "@voltis/modules/Session/Errors/SessionError";

/**
 * Thrown when the session table's name reaches something the session
 * cannot use: a table that lacks columns the session writes, or whose
 * `user_id` column is not of the type `session.userIdType` asks for, or a
 * relation that is not a table. Nothing is changed: `create table if not
 * exists` would silently keep a table of another shape, and a table
 * created in another schema would either never be reached or hide what was
 * found. The message names the schema what was found is in, and every name
 * it advises acting on carries that schema.
 */
export class SessionTableMismatchError extends SessionError
{
    public static override readonly displayName: string = "SessionTableMismatchError";

    public override readonly code = "session-table-mismatch" as const;

    public readonly tableName: string;

    /** The schema the table name reaches it in. */
    public readonly schemaName: string;

    /** What the table name reaches: `table` for a table of another shape, or a `view`, a `sequence` and the like. */
    public readonly relationKind: string;

    public readonly missingColumns: readonly string[];

    /** The type the table's `user_id` column has, or `null` when the column is missing or the relation is not a table. */
    public readonly userIdColumnType: string | null;

    public constructor(unusable: UnusableTableInspection, expectedUserIdColumnType: string, options?: { cause?: unknown })
    {
        const userIdColumnType = unusable.state === "mismatched"
            ? unusable.columnTypes.get(SessionSchemaSql.USER_ID_COLUMN) ?? null
            : null;

        super(SessionTableMismatchError.describe(unusable, userIdColumnType, expectedUserIdColumnType), options);
        this.name = "SessionTableMismatchError";
        this.tableName = unusable.tableName;
        this.schemaName = unusable.schemaName;
        this.relationKind = SearchPathTableInspector.relationKindOf(unusable);
        this.missingColumns = unusable.state === "mismatched" ? unusable.missingColumns : [];
        this.userIdColumnType = userIdColumnType;
    }

    private static describe(
        unusable: UnusableTableInspection,
        userIdColumnType: string | null,
        expectedUserIdColumnType: string
    ): string
    {
        const description = {
            owner: "the session",
            installCommand: "bun voltis session:install-table",
            tableSetting: "session.table",
            dropConsequence: "which signs every visitor out",
        };

        if (unusable.state === "not-a-table" || unusable.missingColumns.length > 0)
        {
            return UnusableTableMessage.compose(unusable, description);
        }

        const typeProblem = `it is not in the shape the session needs, since its user_id column has the type ` +
            `'${String(userIdColumnType)}', where the setting session.userIdType asks for '${expectedUserIdColumnType}'`;

        return `${UnusableTableMessage.compose(unusable, description, typeProblem)} Or change session.userIdType to ` +
            "match the table.";
    }
}
