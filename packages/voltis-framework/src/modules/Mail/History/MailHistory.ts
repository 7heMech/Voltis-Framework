import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { MailAddressRules } from "#voltis/modules/Mail/Composition/MailAddressRules";
import { MailConfigInvalidError } from "#voltis/modules/Mail/Errors/MailConfigInvalidError";
import { MailHistoryTableMissingError } from "#voltis/modules/Mail/Errors/MailHistoryTableMissingError";
import { MailHistoryTable } from "#voltis/modules/Mail/History/MailHistoryTable";
import { MailHistoryTableInstaller } from "#voltis/modules/Mail/History/MailHistoryTableInstaller";
import type { MailSettings } from "#voltis/modules/Mail/MailSettings";
import type { DeclaredMailHistoryTable } from "#voltis/modules/Mail/Types/DeclaredMailHistoryTable";
import type { MailHistoryEntry } from "#voltis/modules/Mail/Types/MailHistoryEntry";

/**
 * The record of what became of each mail, kept in the database: one row
 * for each time a mail was sent or failed, with its recipients and
 * subject and never its body. It is off until `mail.history.enabled` is
 * set, so mail works in an app with no database.
 *
 * A row is written from the same places the mail's events are dispatched
 * from, just before the event. That is never inside a database
 * transaction: a `send()` inside one is refused before it reaches here,
 * and a queued mail's job runs in a context of its own. So a row cannot
 * roll back with someone else's work.
 *
 * A row that cannot be written never fails the mail it describes. The
 * failure is logged on the `Mail` channel and the mail goes on.
 *
 * The database connection is found the first time it is needed, because
 * the Database module is wired after this one registers.
 */
export class MailHistory
{
    public static readonly displayName: string = "MailHistory";

    /** The error Postgres gives for a table that does not exist. */
    private static readonly UNDEFINED_TABLE_SQL_STATE: string = "42P01";

    /** How many rows one statement of a prune deletes. */
    private static readonly PRUNE_CHUNK_SIZE: number = 5_000;

    private readonly historyTable: DeclaredMailHistoryTable;

    public constructor(
        private readonly serviceContainer: ServiceContainer,
        private readonly settings: MailSettings
    )
    {
        this.historyTable = MailHistoryTable.declare(settings.historyTableName);
    }

    /** Whether `config/mail.ts` turns the history on. */
    public get isEnabled(): boolean
    {
        return this.settings.isHistoryEnabled;
    }

    /**
     * Writes one row, when the history is on. It never throws: a failed
     * write is logged, with the mail's id, so the mail it describes is
     * not failed by its own record.
     */
    public async record(entry: MailHistoryEntry): Promise<void>
    {
        if (this.isEnabled === false)
        {
            return;
        }

        try
        {
            const connection = await this.databaseConnection();

            await connection.write.insert(this.historyTable).values({
                id: crypto.randomUUID(),
                messageId: entry.messageId,
                mailer: entry.mailerName,
                status: entry.status,
                mailClass: entry.mailClassName,
                subject: entry.subject,
                sender: entry.sender === null ? null : MailAddressRules.formatForDisplay(entry.sender),
                recipients: entry.recipients,
                attempts: entry.attempts,
                error: entry.error,
                recordedAt: Clock.now(),
            }).execute();
        }
        catch (writeFailure)
        {
            log().channel("Mail").error(
                "A mail's outcome could not be written to the mail history. The mail itself is not affected. If " +
                "the table does not exist, create it with `bun voltis mail:install-table`.",
                {
                    messageId: entry.messageId,
                    status: entry.status,
                    table: this.settings.historyTableName,
                    error: ThrownValueDescriber.messageOf(writeFailure),
                }
            );
        }
    }

    /**
     * Deletes the rows recorded longer ago than `mail.history.retention`,
     * a chunk at a time, and answers how many it deleted. Each chunk is a
     * statement of its own, so a prune that stops partway leaves fewer
     * rows for the next one. `shouldStop` is asked between chunks.
     */
    public async deleteRowsPastRetention(shouldStop: () => boolean = () => false): Promise<number>
    {
        const connection = await this.databaseConnection();
        const history = this.historyTable;
        const recordedBefore = Clock.now().minus(Duration.ofMilliseconds(this.settings.historyRetentionMs));
        let deletedCount = 0;

        while (true)
        {
            const expiredIds = connection.write.from(history)
                .select(history.id)
                .where(history.recordedAt.lte(recordedBefore))
                .limit(MailHistory.PRUNE_CHUNK_SIZE)
                .single();

            const chunkCount = await this.translatingMissingTableError(
                async () => await connection.write.delete(history).where(history.id.in(expiredIds)).execute()
            );

            deletedCount += chunkCount;

            if (chunkCount < MailHistory.PRUNE_CHUNK_SIZE || shouldStop())
            {
                return deletedCount;
            }
        }
    }

    /** The installer `mail:install-table` runs, over the configured table and connection. */
    public async tableInstaller(): Promise<MailHistoryTableInstaller>
    {
        return new MailHistoryTableInstaller(await this.databaseConnection(), this.settings.historyTableName);
    }

    private async translatingMissingTableError<ResultType>(work: () => Promise<ResultType>): Promise<ResultType>
    {
        try
        {
            return await work();
        }
        catch (failure)
        {
            if (failure instanceof QueryExecutionError && failure.sqlState === MailHistory.UNDEFINED_TABLE_SQL_STATE)
            {
                throw new MailHistoryTableMissingError(this.settings.historyTableName, { cause: failure });
            }

            throw failure;
        }
    }

    private async databaseConnection(): Promise<DatabaseConnection>
    {
        if (this.serviceContainer.has(DatabaseManager) === false)
        {
            throw new MailConfigInvalidError(
                "mail.history.enabled",
                "the mail history is kept in a database, and this app has not registered the Database module."
            );
        }

        const databaseManager = await this.serviceContainer.resolve(DatabaseManager);

        return this.settings.historyConnectionName === null
            ? databaseManager.connection()
            : databaseManager.connection(this.settings.historyConnectionName);
    }
}
