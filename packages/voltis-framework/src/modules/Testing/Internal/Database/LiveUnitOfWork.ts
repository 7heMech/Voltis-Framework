import { resetGlobalDatabaseManager, setGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { resetGlobalUnitOfWorkEngine, setGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { wireLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { LiveManagerOptions } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";

/**
 * The live tier's unit of work: a manager over the harness's
 * coordinates, built as `withLiveManager` builds it, and the
 * unit-of-work engine over the same `database.*` tree, its `orm` and
 * `transactions` blocks included, bound to the slots the repositories,
 * `db()` and the commit methods read, as a booted app binds them.
 *
 * Each case binds its own, under an application name of its own so
 * `pg_stat_activity` reads exactly its backends, and runs its requests
 * through `inRequest()`, whose scope ends with the outcome the case
 * states. `release()` shuts the manager down, so no pool outlives the
 * case, and clears the slots once.
 */
export class LiveUnitOfWork
{
    public readonly manager: DatabaseManager;
    public readonly engine: UnitOfWorkEngine;

    private hasBeenReleased: boolean = false;

    private constructor(manager: DatabaseManager, engine: UnitOfWorkEngine)
    {
        this.manager = manager;
        this.engine = engine;
    }

    /**
     * Builds the manager and the engine and binds both to their slots.
     * The test logger is bootstrapped too, unless a test installed its
     * own: the manager logs its shutdown, and the unit of work its
     * request-end report.
     */
    public static bind(harness: LiveDatabaseHarness, options: LiveManagerOptions): LiveUnitOfWork
    {
        ensureTestLoggerBootstrapped();

        const wired = wireLiveManager(harness, options);
        const engine = new UnitOfWorkEngine(
            UnitOfWorkSettings.fromConfig(wired.databaseConfig.orm, wired.databaseConfig.transactions, false),
            wired.container,
            TestEventDispatcher.releaserFor(wired.container)
        );

        setGlobalDatabaseManager(wired.manager);
        setGlobalUnitOfWorkEngine(engine);

        return new LiveUnitOfWork(wired.manager, engine);
    }

    /** The default connection, the harness's. */
    public connection(): DatabaseConnection
    {
        return this.manager.connection();
    }

    /**
     * Runs `work` in a request scope over a store of its own, then ends
     * the scope with `outcome`, as a kernel ends a request, so the
     * request-end report and the database's leak nets run. The scope
     * ends that way whether `work` returns or throws.
     */
    public async inRequest<ResultType>(
        work: () => Promise<ResultType>,
        outcome: ScopeOutcome = { outcome: "completed" }
    ): Promise<ResultType>
    {
        return await runInEndingTestRequestScope(async () => await work(), outcome);
    }

    /**
     * Shuts the manager down and clears the slots `bind()` set, even
     * when the shutdown fails. Idempotent: a second call clears
     * nothing, so it can never unbind a binding another case made since.
     */
    public async release(): Promise<void>
    {
        try
        {
            await this.manager.shutdown();
        }
        finally
        {
            if (this.hasBeenReleased === false)
            {
                this.hasBeenReleased = true;
                resetGlobalUnitOfWorkEngine();
                resetGlobalDatabaseManager();
            }
        }
    }
}
