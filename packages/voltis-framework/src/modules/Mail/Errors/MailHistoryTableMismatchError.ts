import { SearchPathTableInspector } from "#voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { UnusableTableInspection } from "#voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import { UnusableTableMessage } from "#voltis/modules/Database/Schema/Inspection/UnusableTableMessage";
import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown by `mail:install-table` when the mail history's table name
 * reaches something the history cannot use: a table of another shape, or
 * a relation that is not a table. Nothing is changed: `create table if not
 * exists` would silently keep a table of another shape in the schema the
 * install creates in, and a table it created when what was found is in
 * another schema would either never be reached or hide what was found. The
 * message names the schema what was found is in, and every name it
 * advises acting on carries that schema.
 */
export class MailHistoryTableMismatchError extends MailError
{
    public static override readonly displayName: string = "MailHistoryTableMismatchError";

    public override readonly code = "mail-history-table-mismatch" as const;

    public readonly tableName: string;

    /** The schema the table name reaches it in. */
    public readonly schemaName: string;

    /** What the table name reaches: `table` for a table of another shape, or a `view`, a `sequence` and the like. */
    public readonly relationKind: string;

    /** The columns the history writes that the table lacks, or none for a relation that is not a table. */
    public readonly missingColumns: readonly string[];

    public constructor(unusable: UnusableTableInspection, options?: { cause?: unknown })
    {
        super(
            UnusableTableMessage.compose(unusable, {
                owner: "the mail history",
                installCommand: "bun voltis mail:install-table",
                tableSetting: "mail.history.table",
                dropConsequence: "which loses the rows it holds",
            }),
            options
        );
        this.name = "MailHistoryTableMismatchError";
        this.tableName = unusable.tableName;
        this.schemaName = unusable.schemaName;
        this.relationKind = SearchPathTableInspector.relationKindOf(unusable);
        this.missingColumns = unusable.state === "mismatched" ? unusable.missingColumns : [];
    }
}
