/**
 * The one source of the SQL behind the mail history table, which
 * `mail:install-table` runs and `--print` shows. Every statement is
 * idempotent, and an index is named after the table, which is why the
 * table's name is bounded well below what Postgres keeps whole.
 */
export class MailHistorySchemaSql
{
    public static readonly displayName: string = "MailHistorySchemaSql";

    private static readonly INDEXES: readonly {
        readonly suffix: string;
        readonly columns: readonly string[];
    }[] = [
        // For finding what became of one mail by the id its events carry.
        { suffix: "_message_id_idx", columns: ["message_id"] },
        // For the prune of old rows, and for reading the newest first.
        { suffix: "_recorded_at_idx", columns: ["recorded_at"] },
    ];

    private static readonly COLUMNS: readonly (readonly [string, string])[] = [
        ["id", "uuid primary key"],
        ["message_id", "text not null"],
        ["mailer", "text not null"],
        ["status", "text not null"],
        ["mail_class", "text"],
        ["subject", "text"],
        ["sender", "text"],
        ["recipients", "jsonb not null"],
        ["attempts", "integer not null"],
        ["error", "text"],
        ["recorded_at", "timestamptz(3) not null"],
    ];

    /** What the table's name has to leave room for. */
    public static readonly LONGEST_INDEX_SUFFIX_BYTES: number = Math.max(
        ...MailHistorySchemaSql.INDEXES.map((index) => index.suffix.length)
    );

    public static render(tableName: string): string
    {
        const quotedTable = MailHistorySchemaSql.quoteIdentifier(tableName);
        const columnLines = MailHistorySchemaSql.COLUMNS
            .map(([columnName, columnType]) => `    ${MailHistorySchemaSql.quoteIdentifier(columnName)} ${columnType}`)
            .join(",\n");
        const indexLines = MailHistorySchemaSql.INDEXES.map((index) =>
        {
            const quotedIndex = MailHistorySchemaSql.quoteIdentifier(`${tableName}${index.suffix}`);
            const quotedColumns = index.columns
                .map((columnName) => MailHistorySchemaSql.quoteIdentifier(columnName))
                .join(", ");

            return `create index if not exists ${quotedIndex} on ${quotedTable} (${quotedColumns});`;
        });

        return [`create table if not exists ${quotedTable} (\n${columnLines}\n);`, ...indexLines].join("\n");
    }

    public static columnNames(): readonly string[]
    {
        return MailHistorySchemaSql.COLUMNS.map(([columnName]) => columnName);
    }

    public static quoteIdentifier(identifier: string): string
    {
        return `"${identifier.replaceAll('"', '""')}"`;
    }
}
