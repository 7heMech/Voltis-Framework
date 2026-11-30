import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { UnusableTableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";

/**
 * Thrown by `auth:install-tables` when a table's name reaches something
 * auth cannot use: a table that lacks a column the framework writes, or
 * whose key is not of the kind its declaration gives it, or a relation
 * that is not a table. Nothing is changed: `create table if not exists`
 * would silently keep a table of another shape, and the install never
 * alters a table that is already there.
 */
export class AuthTableMismatchError extends AuthError
{
    public static override readonly displayName: string = "AuthTableMismatchError";

    public override readonly code = "auth-table-mismatch" as const;

    public readonly tableName: string;

    /** The schema the table name reaches it in. */
    public readonly schemaName: string;

    /**
     * What the table name reaches: `table` for a table of another shape,
     * or a `view`, a `sequence` and the like.
     */
    public readonly relationKind: string;

    /** The columns the framework writes that the table lacks. */
    public readonly missingColumns: readonly string[];

    public constructor(unusable: UnusableTableInspection, keyTypeProblem: string | null, options?: { cause?: unknown })
    {
        super(AuthTableMismatchError.messageFor(unusable, keyTypeProblem), options);
        this.name = "AuthTableMismatchError";
        this.tableName = unusable.tableName;
        this.schemaName = unusable.schemaName;
        this.relationKind = SearchPathTableInspector.relationKindOf(unusable);
        this.missingColumns = unusable.state === "mismatched" ? unusable.missingColumns : [];
    }

    private static messageFor(unusable: UnusableTableInspection, keyTypeProblem: string | null): string
    {
        const qualifiedName = SearchPathTableInspector.qualifiedName(unusable.schemaName, unusable.tableName);
        const found = `Auth cannot use '${qualifiedName}', which the table name '${unusable.tableName}' reaches on the search path`;

        if (unusable.state === "not-a-table")
        {
            return `${found}: it is a ${unusable.relationKind}, not a table. Nothing was changed. Remove or rename the ` +
                `${unusable.relationKind}, or declare the table under another name.`;
        }

        const problem = unusable.missingColumns.length > 0
            ? `it lacks the columns ${unusable.missingColumns.join(", ")}`
            : keyTypeProblem ?? "it is not in the shape auth needs";

        return `${found}: ${problem}. Nothing was changed, since the install never alters a table that is already there. ` +
            "Bring the table to the shape 'bun voltis auth:install-tables --print' shows, or declare the table under another name.";
    }
}
