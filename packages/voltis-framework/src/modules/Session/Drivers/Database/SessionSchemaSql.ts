import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";

/**
 * The one source of the SQL behind the sessions table, which
 * `session:install-table` runs and `--print` shows. Every statement is
 * idempotent, and an index is named after the table, which is why the
 * table's name is bounded well below what Postgres keeps whole.
 */
export class SessionSchemaSql
{
    public static readonly displayName: string = "SessionSchemaSql";

    public static readonly USER_ID_COLUMN: string = "user_id";

    private static readonly INDEXES: readonly {
        readonly suffix: string;
        readonly columns: readonly string[];
        readonly isUnique: boolean;
    }[] = [
        // A request finds its session by the hash of the ID it presents.
        { suffix: "_token_hash_idx", columns: ["token_hash"], isUnique: true },
        // For listing and revoking one user's sessions.
        { suffix: "_user_id_idx", columns: ["user_id"], isUnique: false },
        // Both for the prune of expired sessions.
        { suffix: "_expires_at_idx", columns: ["expires_at"], isUnique: false },
        { suffix: "_last_activity_at_idx", columns: ["last_activity_at"], isUnique: false },
    ];

    /** What the table's name has to leave room for. */
    public static readonly LONGEST_INDEX_SUFFIX_BYTES: number = Math.max(
        ...SessionSchemaSql.INDEXES.map((index) => index.suffix.length)
    );

    public static render(tableName: string, userIdType: SessionUserIdType): string
    {
        const quotedTable = SessionSchemaSql.quoteIdentifier(tableName);
        const columnLines = SessionSchemaSql.columnsFor(userIdType)
            .map(([columnName, columnType]) => `    ${SessionSchemaSql.quoteIdentifier(columnName)} ${columnType}`)
            .join(",\n");
        const indexLines = SessionSchemaSql.INDEXES.map((index) =>
        {
            const quotedIndex = SessionSchemaSql.quoteIdentifier(`${tableName}${index.suffix}`);
            const quotedColumns = index.columns.map((columnName) => SessionSchemaSql.quoteIdentifier(columnName)).join(", ");

            return `create ${index.isUnique ? "unique " : ""}index if not exists ${quotedIndex} on ${quotedTable} (${quotedColumns});`;
        });

        return [`create table if not exists ${quotedTable} (\n${columnLines}\n);`, ...indexLines].join("\n");
    }

    public static columnNames(): readonly string[]
    {
        return SessionSchemaSql.columnsFor(SessionUserIdType.Bigint).map(([columnName]) => columnName);
    }

    /** The type Postgres reports for the `user_id` column of each setting. */
    public static userIdColumnTypeOf(userIdType: SessionUserIdType): string
    {
        return userIdType === SessionUserIdType.Uuid ? "uuid" : "bigint";
    }

    public static quoteIdentifier(identifier: string): string
    {
        return `"${identifier.replaceAll('"', '""')}"`;
    }

    private static columnsFor(userIdType: SessionUserIdType): readonly (readonly [string, string])[]
    {
        return [
            ["id", "uuid primary key"],
            ["token_hash", "text not null"],
            [SessionSchemaSql.USER_ID_COLUMN, SessionSchemaSql.userIdColumnTypeOf(userIdType)],
            ["payload", "jsonb not null"],
            ["ip_address", "text"],
            ["user_agent", "text"],
            ["created_at", "timestamptz(3) not null"],
            ["last_activity_at", "timestamptz(3) not null"],
            ["expires_at", "timestamptz(3) not null"],
            ["lock_owner", "uuid"],
            ["locked_until", "timestamptz(3)"],
        ];
    }
}
