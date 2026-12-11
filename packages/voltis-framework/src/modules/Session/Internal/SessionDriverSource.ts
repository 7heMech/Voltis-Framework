import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { SessionDriver } from "#voltis/modules/Session/Contracts/SessionDriver";
import { DatabaseSessionDriver } from "#voltis/modules/Session/Drivers/Database/DatabaseSessionDriver";
import { SessionTableInstaller } from "#voltis/modules/Session/Drivers/Database/SessionTableInstaller";
import { SessionConfigInvalidError } from "#voltis/modules/Session/Errors/SessionConfigInvalidError";
import { SessionInTransactionError } from "#voltis/modules/Session/Errors/SessionInTransactionError";
import type { SessionSettings } from "#voltis/modules/Session/SessionSettings";

/**
 * Builds the session's driver the first time it is needed, and keeps it
 * for the boot: one per app, shared by everything in the module that
 * reaches the store.
 *
 * It is built lazily because the Database module's manager is wired after
 * this module registers, and because an app with sessions off never needs
 * a driver at all.
 */
export class SessionDriverSource
{
    public static readonly displayName: string = "SessionDriverSource";

    private builtDriver: SessionDriver | null = null;

    public constructor(
        private readonly container: ServiceContainer,
        private readonly settings: SessionSettings
    ) {}

    public async driver(): Promise<SessionDriver>
    {
        if (this.builtDriver === null)
        {
            this.builtDriver = new DatabaseSessionDriver(
                await this.databaseConnection(),
                this.settings.tableName,
                this.settings.userIdType
            );
        }

        return this.builtDriver;
    }

    public async tableInstaller(): Promise<SessionTableInstaller>
    {
        return new SessionTableInstaller(await this.databaseConnection(), this.settings.tableName, this.settings.userIdType);
    }

    /**
     * Refuses to go on inside a database transaction, whichever connection
     * it is on, with `operation` naming what was attempted. A session
     * write that joined a transaction would roll back with it, and one on
     * another connection could wait for ever on a row that transaction
     * holds, so every write made outside a request's own save asks first.
     */
    public async requireOutsideTransaction(operation: string): Promise<void>
    {
        if (this.container.has(DatabaseManager) === false)
        {
            return;
        }

        const databaseManager = await this.container.resolve(DatabaseManager);

        // `null`: the write may join no transaction, so anything but
        // `none` says a transaction runs around the calling code.
        const placement = await databaseManager.transactionPlacementFor(null);

        if (placement.outcome !== "none")
        {
            throw new SessionInTransactionError(operation, placement.outcome);
        }
    }

    private async databaseConnection(): Promise<DatabaseConnection>
    {
        if (this.container.has(DatabaseManager) === false)
        {
            throw new SessionConfigInvalidError(
                "session.driver",
                "the database store needs the Database module, which this app has not registered."
            );
        }

        const databaseManager = await this.container.resolve(DatabaseManager);

        return this.settings.connectionName === null
            ? databaseManager.connection()
            : databaseManager.connection(this.settings.connectionName);
    }
}
