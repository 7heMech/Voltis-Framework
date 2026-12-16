import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { DatabaseRequestState } from "#voltis/modules/Database/Internal/DatabaseRequestState";
import { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { makePaginationSettings } from "#voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import type { DatabaseConfigShape } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseDriver } from "#voltis/modules/Database/Drivers/DatabaseDriver";
import type { PaginationSettings } from "#voltis/modules/Pagination/PaginationSettings";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";

export type DatabaseManagerTestWiringOptions = {
    /** The `database.*` tree the manager reads. */
    readonly databaseConfig: DatabaseConfigShape;

    /** A fake driver, or the real `PostgresDriver` for the live tier. */
    readonly driver: DatabaseDriver;

    /** The application name a connection without its own takes. */
    readonly fallbackApplicationName: string;

    /**
     * Registered on the container, for the suites that read or write
     * an encrypted column; none when absent.
     */
    readonly encryptionManager?: EncryptionManager;

    /**
     * The settings the cursor codec and the request reader read;
     * `makePaginationSettings()` (`Plain` cursors) when absent.
     */
    readonly paginationSettings?: PaginationSettings;

    /** Builds each request's `DatabaseRequestState`; a plain one when absent. */
    readonly requestStateFactory?: () => DatabaseRequestState;
};

/**
 * A manager and the container it resolves its request state and
 * encryption through.
 */
export type WiredDatabaseManager = {
    readonly manager: DatabaseManager;
    readonly container: ServiceContainer;
};

/**
 * Builds a `DatabaseManager` over a container holding what a booted
 * app's holds for the database — the request-scoped
 * `DatabaseRequestState`, the `EncryptionManager` when given, and the
 * manager itself, under the typeName the Database module registers it
 * by — so a test states its scenario, not its wiring. Code that asks the
 * container whether a transaction is open, as the session store and the
 * Mail module do, finds the manager there. The one place the fake
 * database and the live tier's managers are assembled.
 */
export class DatabaseManagerTestWiring
{
    public static build(options: DatabaseManagerTestWiringOptions): WiredDatabaseManager
    {
        const container = createTestServiceContainer();
        const requestStateFactory = options.requestStateFactory ?? ((): DatabaseRequestState => new DatabaseRequestState());

        container.registerFrameworkRequestScopedFactory(DatabaseRequestState, requestStateFactory, "DatabaseRequestState");

        if (options.encryptionManager !== undefined)
        {
            container.registerFrameworkSingleton(EncryptionManager as never, options.encryptionManager as never, "EncryptionManager");
        }

        const manager = new DatabaseManager(
            options.databaseConfig,
            container,
            options.fallbackApplicationName,
            options.driver,
            options.paginationSettings ?? makePaginationSettings()
        );

        // The container only uses the class as a lookup token, as the
        // Database module's own registration does.
        container.registerFrameworkSingleton(
            DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
            manager,
            "DatabaseManager"
        );

        return { manager: manager, container: container };
    }
}
