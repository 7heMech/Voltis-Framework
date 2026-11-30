import { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { TransactionPlacementOutcome } from "@voltis/modules/Database/Types/TransactionPlacementOutcome";

/**
 * How the Auth module reaches the database: through the container, the
 * first time something needs it. The Database module registers after
 * this one, so its manager cannot be handed over when the Auth module's
 * services are built, and an app that uses no auth never asks.
 */
export class AuthDatabaseSource
{
    public static readonly displayName: string = "AuthDatabaseSource";

    public constructor(private readonly container: ServiceContainer) {}

    /**
     * The name of the connection a table is on: the one its declaration
     * names, or the app's default connection.
     */
    public async connectionNameFor(declaredConnectionName: string | null): Promise<string>
    {
        return declaredConnectionName ?? (await this.databaseManager()).defaultConnectionName();
    }

    public async connectionNamed(connectionName: string): Promise<DatabaseConnection>
    {
        return (await this.databaseManager()).connection(connectionName);
    }

    /**
     * Where work that writes through `connectionName` can go among the
     * transactions around the calling code, or, with `null`, whether any
     * transaction runs around it at all.
     */
    public async transactionPlacementFor(connectionName: string | null): Promise<TransactionPlacementOutcome>
    {
        return await (await this.databaseManager()).transactionPlacementFor(connectionName);
    }

    private async databaseManager(): Promise<DatabaseManager>
    {
        if (this.container.has(DatabaseManager) === false)
        {
            throw new AuthConfigInvalidError(
                "auth",
                "users are kept in a database, and this app has not registered the Database module."
            );
        }

        return await this.container.resolve(DatabaseManager);
    }
}
