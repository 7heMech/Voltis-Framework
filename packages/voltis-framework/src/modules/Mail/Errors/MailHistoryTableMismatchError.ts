import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when a table with the mail history's name has another shape: it
 * lacks columns the history writes. Nothing is changed, since
 * `create table if not exists` would silently keep such a table.
 */
export class MailHistoryTableMismatchError extends MailError
{
    public static override readonly displayName: string = "MailHistoryTableMismatchError";

    public override readonly code = "mail-history-table-mismatch" as const;

    public readonly tableName: string;

    public readonly missingColumns: readonly string[];

    public constructor(tableName: string, missingColumns: readonly string[], options?: { cause?: unknown })
    {
        super(
            `A table named '${tableName}' exists but is not the mail history's: it lacks the columns ` +
            `${missingColumns.join(", ")}. Nothing was changed. Give the mail history another table with the ` +
            "setting mail.history.table, or drop this one and run 'bun voltis mail:install-table' again, which " +
            "loses the rows it holds.",
            options
        );
        this.name = "MailHistoryTableMismatchError";
        this.tableName = tableName;
        this.missingColumns = missingColumns;
    }
}
