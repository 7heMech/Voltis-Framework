import type {
    QueueTableKey,
    ResolvedQueueTableNames,
} from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";

/**
 * The one source of the SQL behind the queue's tables, which
 * `queue:install-tables` runs and `--print` shows. Every statement is
 * idempotent, and an index is named after its table, which is why a table
 * name is bounded well below what Postgres keeps whole.
 */
export class QueueSchemaSql
{
    public static readonly displayName: string = "QueueSchemaSql";

    private static readonly JOB_COLUMNS: readonly (readonly [string, string])[] = [
        ["id", "uuid primary key"],
        ["queue", "text not null"],
        ["kind", "text not null"],
        ["job", "text not null"],
        ["payload", "jsonb"],
        ["attempts", "integer not null"],
        ["max_attempts", "integer not null"],
        ["timeout_ms", "integer"],
        ["backoff", "jsonb not null"],
        ["on_lease_lost", "text not null"],
        ["run_once", "boolean not null"],
        ["available_at", "timestamptz(3) not null"],
        ["reserved_at", "timestamptz(3)"],
        ["reserved_until", "timestamptz(3)"],
        ["reserved_by", "text"],
        ["started_at", "timestamptz(3)"],
        ["wait_ms", "bigint"],
        ["last_error", "text"],
        ["created_at", "timestamptz(3) not null"],
    ];

    private static readonly COLUMNS: Readonly<Record<QueueTableKey, readonly (readonly [string, string])[]>> = {
        jobs: QueueSchemaSql.JOB_COLUMNS,
        failed: [
            ...QueueSchemaSql.JOB_COLUMNS,
            ["failure_kind", "text not null"],
            ["error_class", "text not null"],
            ["error_message", "text not null"],
            ["error_stack", "text"],
            ["failed_at", "timestamptz(3) not null"],
        ],
        finished: [
            ...QueueSchemaSql.JOB_COLUMNS,
            ["duration_ms", "bigint not null"],
            ["finished_at", "timestamptz(3) not null"],
        ],
        schedules: [
            ["task", "text primary key"],
            ["job", "text not null"],
            ["last_run_due_at", "timestamptz(3) not null"],
        ],
    };

    private static readonly INDEXES: Readonly<Record<QueueTableKey, readonly (readonly [string, readonly string[]])[]>> = {
        jobs: [
            ["_queue_available_idx", ["queue", "available_at", "id"]],
            // For a worker running every queue, which names none to look under.
            ["_available_idx", ["available_at", "id"]],
        ],
        failed: [
            ["_failed_at_idx", ["failed_at"]],
            ["_kind_failed_at_idx", ["failure_kind", "failed_at"]],
        ],
        finished: [
            ["_finished_at_idx", ["finished_at"]],
        ],
        schedules: [],
    };

    /** What a table name has to leave room for. */
    public static readonly LONGEST_INDEX_SUFFIX_BYTES: number = Math.max(
        ...Object.values(QueueSchemaSql.INDEXES).flat().map(([suffix]) => suffix.length)
    );

    private static readonly TABLE_KEYS: readonly QueueTableKey[] = ["jobs", "failed", "finished", "schedules"];

    public static render(names: ResolvedQueueTableNames): string
    {
        return QueueSchemaSql.renderTables(names, QueueSchemaSql.TABLE_KEYS);
    }

    /** The statements that create `tableKeys`' tables alone, in the order `render()` writes them. */
    public static renderTables(names: ResolvedQueueTableNames, tableKeys: readonly QueueTableKey[]): string
    {
        return QueueSchemaSql.TABLE_KEYS
            .filter((tableKey) => tableKeys.includes(tableKey))
            .map((tableKey) => QueueSchemaSql.renderTable(tableKey, names[tableKey]))
            .join("\n\n");
    }

    public static columnNamesOf(tableKey: QueueTableKey): readonly string[]
    {
        return QueueSchemaSql.COLUMNS[tableKey].map(([columnName]) => columnName);
    }

    public static quoteIdentifier(identifier: string): string
    {
        return `"${identifier.replaceAll('"', '""')}"`;
    }

    private static renderTable(tableKey: QueueTableKey, tableName: string): string
    {
        const quotedTable = QueueSchemaSql.quoteIdentifier(tableName);
        const columnLines = QueueSchemaSql.COLUMNS[tableKey]
            .map(([columnName, columnType]) => `    ${QueueSchemaSql.quoteIdentifier(columnName)} ${columnType}`)
            .join(",\n");
        const indexLines = QueueSchemaSql.INDEXES[tableKey].map(([suffix, indexedColumns]) =>
        {
            const quotedIndex = QueueSchemaSql.quoteIdentifier(`${tableName}${suffix}`);
            const quotedColumns = indexedColumns.map((columnName) => QueueSchemaSql.quoteIdentifier(columnName)).join(", ");

            return `create index if not exists ${quotedIndex} on ${quotedTable} (${quotedColumns});`;
        });

        return [`create table if not exists ${quotedTable} (\n${columnLines}\n);`, ...indexLines].join("\n");
    }
}
