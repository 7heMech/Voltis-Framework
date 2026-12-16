import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when the mail history's table does not exist, on a statement
 * that needs it. A send never throws it: a row that cannot be written is
 * logged, and the mail goes on. `mail:prune` does.
 */
export class MailHistoryTableMissingError extends MailError
{
    public static override readonly displayName: string = "MailHistoryTableMissingError";

    public override readonly code = "mail-history-table-missing" as const;

    public readonly tableName: string;

    public constructor(tableName: string, options?: { cause?: unknown })
    {
        super(
            `The mail history table '${tableName}' does not exist. Create it with 'bun voltis mail:install-table', ` +
            "or set mail.history.enabled to false if this app keeps no mail history.",
            options
        );
        this.name = "MailHistoryTableMissingError";
        this.tableName = tableName;
    }
}
