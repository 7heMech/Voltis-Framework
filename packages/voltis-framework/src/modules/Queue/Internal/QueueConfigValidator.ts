import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";
import { QueueSchemaSql } from "#voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import { QueueTables } from "#voltis/modules/Queue/Drivers/Database/QueueTables";
import type { QueueTableKey } from "#voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import { QueueConfigInvalidError } from "#voltis/modules/Queue/Errors/QueueConfigInvalidError";
import { QueueValueDomain } from "#voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueValueRule } from "#voltis/modules/Queue/Types/QueueValueRule";

/**
 * Checks the `queue.*` tree at boot, so a mistake surfaces as a clear
 * `QueueConfigInvalidError` naming the exact key, never later as an opaque
 * failure when a job is queued. Whether a named database connection exists
 * is checked in the module's `boot()`, once the Database module has wired
 * its manager.
 */
export class QueueConfigValidator
{
    public static readonly displayName: string = "QueueConfigValidator";

    /**
     * Unquoted identifiers, because a table name is interpolated into the SQL
     * `queue:install-tables` runs.
     */
    private static readonly TABLE_NAME_PATTERN: RegExp = /^[A-Za-z_][A-Za-z0-9_]*$/u;

    /**
     * What leaves room for the indexes named after a table, inside the longest
     * identifier Postgres keeps whole: it truncates anything longer, silently,
     * which could leave two indexes one name.
     */
    private static readonly MAXIMUM_TABLE_NAME_BYTES: number = 63 - QueueSchemaSql.LONGEST_INDEX_SUFFIX_BYTES;

    private static readonly TABLE_KEYS: readonly QueueTableKey[] = ["jobs", "failed", "finished", "schedules"];

    public static validate(queueConfig: QueueConfigShape): void
    {
        QueueConfigValidator.validateConnections(queueConfig);
        QueueConfigValidator.validateDefault(queueConfig);
        QueueConfigValidator.validateOptionalValue(queueConfig.defaultQueue, "queue.defaultQueue", QueueValueDomain.APP_QUEUE_NAME);
        QueueConfigValidator.validateJobDefaults(queueConfig);
        QueueConfigValidator.validateWorker(queueConfig);
        QueueConfigValidator.validateFinishedJobs(queueConfig);
    }

    private static validateConnections(queueConfig: QueueConfigShape): void
    {
        if (QueueConfigValidator.isPlainObject(queueConfig.connections) === false
            || Object.keys(queueConfig.connections).length === 0)
        {
            throw new QueueConfigInvalidError("queue.connections", "must be an object declaring at least one connection.");
        }

        for (const [connectionName, entry] of Object.entries(queueConfig.connections))
        {
            QueueConfigValidator.validateConnectionEntry(entry, `queue.connections.${connectionName}`);
        }

        QueueConfigValidator.validateTableOwnership(queueConfig);
    }

    /**
     * Every table a database queue connection keeps is its own: no two of
     * its tables share a name, and no two queue connections on one database
     * connection share a table, whether a name is configured or the queue's
     * own. Two queue connections over one table would each prune it, and
     * each one's workers would take the other's jobs while naming their own
     * connection to them. Tables are compared by the name of the database
     * connection they are on, so two names in `config/database.ts` for one
     * database are not seen to be the same.
     */
    private static validateTableOwnership(queueConfig: QueueConfigShape): void
    {
        const tableOwners = new Map<string, { readonly queueConnectionName: string; readonly tableKey: QueueTableKey }>();

        for (const [queueConnectionName, entry] of Object.entries(queueConfig.connections))
        {
            if (entry.driver !== "database")
            {
                continue;
            }

            const resolvedNames = QueueTables.resolveNames(entry.tables);

            for (const tableKey of QueueConfigValidator.TABLE_KEYS)
            {
                const tableName = resolvedNames[tableKey];
                const ownershipKey = JSON.stringify([entry.connection, tableName]);
                const owner = tableOwners.get(ownershipKey);

                if (owner === undefined)
                {
                    tableOwners.set(ownershipKey, { queueConnectionName: queueConnectionName, tableKey: tableKey });

                    continue;
                }

                const isNameConfigured = entry.tables !== undefined && Object.hasOwn(entry.tables, tableKey);
                const leftOutNote = isNameConfigured
                    ? ""
                    : " The setting is left out, so it takes the queue's own name for the table.";
                const problem = owner.queueConnectionName === queueConnectionName
                    ? `names the table '${tableName}', which is already its ${owner.tableKey} table: each of the queue's ` +
                        "tables needs a table of its own."
                    : `names the table '${tableName}' on database connection '${entry.connection}', which queue connection ` +
                        `'${owner.queueConnectionName}' already uses as its ${owner.tableKey} table. Two queue connections ` +
                        "over one table would each prune it, and each one's workers would take the other's jobs: give this " +
                        "connection tables of its own, or remove one of the two.";

                throw new QueueConfigInvalidError(
                    `queue.connections.${queueConnectionName}.tables.${tableKey}`,
                    `${problem}${leftOutNote}`
                );
            }
        }
    }

    private static validateConnectionEntry(entry: unknown, entryKeyPath: string): void
    {
        if (QueueConfigValidator.isPlainObject(entry) === false)
        {
            throw new QueueConfigInvalidError(entryKeyPath, "must be an object with a 'driver'.");
        }

        const record = entry as Record<string, unknown>;
        const driver = record["driver"];

        if (driver === "sync")
        {
            return;
        }

        if (driver !== "database")
        {
            throw new QueueConfigInvalidError(`${entryKeyPath}.driver`, "must be 'sync' or 'database'.");
        }

        const connection = record["connection"];

        if (typeof connection !== "string" || connection.length === 0)
        {
            throw new QueueConfigInvalidError(`${entryKeyPath}.connection`, "must name a connection from config/database.ts.");
        }

        QueueConfigValidator.validateTables(record["tables"], `${entryKeyPath}.tables`);
    }

    private static validateTables(tables: unknown, tablesKeyPath: string): void
    {
        if (tables === undefined)
        {
            return;
        }

        if (QueueConfigValidator.isPlainObject(tables) === false)
        {
            throw new QueueConfigInvalidError(tablesKeyPath, "must be an object of table names.");
        }

        for (const [tableKey, tableName] of Object.entries(tables as Record<string, unknown>))
        {
            if (QueueConfigValidator.isTableKey(tableKey) === false)
            {
                throw new QueueConfigInvalidError(
                    `${tablesKeyPath}.${tableKey}`,
                    `is not a table the queue keeps: it keeps ${QueueConfigValidator.TABLE_KEYS.join(", ")}.`
                );
            }

            if (QueueConfigValidator.isTableName(tableName) === false)
            {
                throw new QueueConfigInvalidError(
                    `${tablesKeyPath}.${tableKey}`,
                    "must be an unquoted SQL identifier of letters, digits and underscores, starting with a letter or " +
                    `underscore, of at most ${QueueConfigValidator.MAXIMUM_TABLE_NAME_BYTES} characters.`
                );
            }
        }
    }

    private static isTableKey(tableKey: string): tableKey is QueueTableKey
    {
        return (QueueConfigValidator.TABLE_KEYS as readonly string[]).includes(tableKey);
    }

    private static isTableName(tableName: unknown): boolean
    {
        return typeof tableName === "string"
            && QueueConfigValidator.TABLE_NAME_PATTERN.test(tableName)
            && tableName.length <= QueueConfigValidator.MAXIMUM_TABLE_NAME_BYTES;
    }

    private static validateDefault(queueConfig: QueueConfigShape): void
    {
        const configuredNames = Object.keys(queueConfig.connections);

        if (typeof queueConfig.default !== "string" || configuredNames.includes(queueConfig.default) === false)
        {
            throw new QueueConfigInvalidError(
                "queue.default",
                `must name a configured connection. Configured connections: ${configuredNames.join(", ")}.`
            );
        }
    }

    private static validateJobDefaults(queueConfig: QueueConfigShape): void
    {
        const jobs: unknown = queueConfig.jobs;

        if (QueueConfigValidator.requireOptionalBlock(jobs, "queue.jobs") === false)
        {
            return;
        }

        const record = jobs as Record<string, unknown>;

        QueueConfigValidator.validateOptionalValue(record["maxAttempts"], "queue.jobs.maxAttempts", QueueValueDomain.MAX_ATTEMPTS);
        QueueConfigValidator.validateOptionalValue(record["timeout"], "queue.jobs.timeout", QueueValueDomain.TIMEOUT);
        QueueConfigValidator.validateOptionalValue(record["backoff"], "queue.jobs.backoff", QueueValueDomain.BACKOFF);
        QueueConfigValidator.validateOptionalValue(record["onLeaseLost"], "queue.jobs.onLeaseLost", QueueValueDomain.ON_LEASE_LOST);
    }

    private static validateWorker(queueConfig: QueueConfigShape): void
    {
        const worker: unknown = queueConfig.worker;

        if (QueueConfigValidator.requireOptionalBlock(worker, "queue.worker") === false)
        {
            return;
        }

        const record = worker as Record<string, unknown>;

        QueueConfigValidator.validateOptionalValue(record["lease"], "queue.worker.lease", QueueValueDomain.TIMER_WINDOW);
        QueueConfigValidator.validateOptionalValue(record["pollInterval"], "queue.worker.pollInterval", QueueValueDomain.TIMER_WINDOW);
        QueueConfigValidator.validateOptionalValue(record["drainTimeout"], "queue.worker.drainTimeout", QueueValueDomain.TIMER_WINDOW_OR_ZERO);
        QueueConfigValidator.validateOptionalValue(record["blockedThreadGrace"], "queue.worker.blockedThreadGrace", QueueValueDomain.BLOCKED_THREAD_GRACE);
    }

    private static validateFinishedJobs(queueConfig: QueueConfigShape): void
    {
        const finishedJobs: unknown = queueConfig.finishedJobs;

        if (QueueConfigValidator.requireOptionalBlock(finishedJobs, "queue.finishedJobs") === false)
        {
            return;
        }

        const record = finishedJobs as Record<string, unknown>;
        const enabled = record["enabled"];

        if (enabled !== undefined && typeof enabled !== "boolean")
        {
            throw new QueueConfigInvalidError("queue.finishedJobs.enabled", "must be true or false.");
        }

        QueueConfigValidator.validateOptionalValue(record["retention"], "queue.finishedJobs.retention", QueueValueDomain.FIXED_DURATION);
    }

    /**
     * Whether the block is there to read. One that is there must be an
     * object.
     */
    private static requireOptionalBlock(block: unknown, keyPath: string): boolean
    {
        if (block === undefined)
        {
            return false;
        }

        if (QueueConfigValidator.isPlainObject(block) === false)
        {
            throw new QueueConfigInvalidError(keyPath, "must be an object.");
        }

        return true;
    }

    private static validateOptionalValue(value: unknown, keyPath: string, rule: QueueValueRule): void
    {
        if (value !== undefined && rule.accepts(value) === false)
        {
            throw new QueueConfigInvalidError(keyPath, rule.requirement);
        }
    }

    private static isPlainObject(value: unknown): boolean
    {
        return typeof value === "object" && value !== null && Array.isArray(value) === false;
    }
}
