import { config } from "#voltis/modules/Config/Helpers/config";
import { DatabaseBootChecker } from "#voltis/modules/Database/Internal/DatabaseBootChecker";
import { DatabaseConfigMissingError } from "#voltis/modules/Database/Errors/DatabaseConfigMissingError";
import { DatabaseConfigValidator } from "#voltis/modules/Database/Internal/DatabaseConfigValidator";
import { DatabaseBootCheckFailedError } from "#voltis/modules/Database/Errors/DatabaseBootCheckFailedError";
import { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { DatabaseRequestState } from "#voltis/modules/Database/Internal/DatabaseRequestState";
import { BootCheckMode } from "#voltis/modules/Database/Types/BootCheckMode";
import { PostgresDriver } from "#voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { setGlobalDatabaseManager } from "#voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { setGlobalUnitOfWorkEngine } from "#voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { DomainEventReleaser } from "#voltis/modules/Database/Orm/UnitOfWork/DomainEventReleaser";
import { UnitOfWorkEngine } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import { UnitOfWorkSettings } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { PaginationSettings } from "#voltis/modules/Pagination/PaginationSettings";
import { DatabaseConfigInvalidError } from "#voltis/modules/Database/Errors/DatabaseConfigInvalidError";
import { DEFAULT_SHUTDOWN_TIMEOUT_MS } from "#voltis/modules/System/Config/ShutdownConfig";
import { Events } from "#voltis/modules/Events/Events";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";
import type { DatabaseConfigShape } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseDriver } from "#voltis/modules/Database/Drivers/DatabaseDriver";
import type { PaginationConfigShape } from "#voltis/modules/Pagination/Config/PaginationConfig";
import type { ShutdownBudget } from "#voltis/modules/System/Shutdown/ShutdownBudget";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

/**
 * Config keys this module requires at boot. `database.default` may be
 * null (the explicit "this app uses no database" state) and
 * `database.connections` may be empty — but the KEYS must exist, so a
 * missing `config/database.ts` fails loud instead of booting an app
 * whose database story is silently undefined.
 */
const REQUIRED_DATABASE_CONFIG_KEYS: readonly string[] = [
    "database.default",
    "database.connections",
    "database.bootCheck",
];

/**
 * Mirrors the `Application` fallback for `app.name` — the value only
 * feeds `application_name` in `pg_stat_activity`, so a nameless dev
 * app stays readable there too.
 */
const FALLBACK_APPLICATION_NAME = "Voltis Application";

/**
 * Wires the Database module into the framework:
 *
 *   - `register()`  validates the `database.*` tree (presence, then
 *                   structure — including a socket-free dry run of
 *                   target resolution per configured side, so a
 *                   malformed URL or out-of-domain number fails at
 *                   boot, never at first query), reads the
 *                   `pagination.*` tree the Pagination module
 *                   validated earlier in the same pass (the cursor
 *                   protection and the page-size default and
 *                   ceiling), constructs the singleton
 *                   `DatabaseManager` (no sockets), binds
 *                   it on the global accessor (so `DB.*` / `db()`
 *                   work from any later hook without a container
 *                   round-trip), binds the unit-of-work engine on
 *                   its own slot, and registers the injectable
 *                   surfaces: `DatabaseManager`, the default
 *                   `DatabaseConnection` (lazy — resolving it with
 *                   `default: null` throws
 *                   `DatabaseNotConfiguredError`), and the
 *                   request-scoped `DatabaseRequestState` the sticky
 *                   router reads through each invocation's store.
 *
 *   - `boot()`      runs the liveness check per `database.bootCheck`
 *                   ("off" | "warn" | "require") and records the
 *                   report on the manager for the serve-time status
 *                   box. Only "require" promotes an unreachable
 *                   connection to a boot failure — shape is code,
 *                   reachability is environment.
 *
 *   - `shutdown()`  drains every pool of every instantiated
 *                   connection — the framework's first real teardown
 *                   hook. Runs in the reverse-order framework pass,
 *                   after userland hooks, so app teardown can still
 *                   query on the way down.
 */
export class DatabaseFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "DatabaseFrameworkModule";

    private manager: DatabaseManager | null = null;
    private driver: DatabaseDriver | null = null;

    public override register(container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_DATABASE_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new DatabaseConfigMissingError(requiredKey);
            }
        }

        const databaseConfig = config.getOrFail<DatabaseConfigShape>("database");
        const fallbackApplicationName = config.get<string>("app.name", FALLBACK_APPLICATION_NAME);

        const driver = this.createDriver();
        DatabaseConfigValidator.validate(databaseConfig, driver, fallbackApplicationName);

        // The Pagination module validated the `pagination.*` tree earlier
        // in this same register pass — it precedes this module in
        // `FrameworkModules.ts` — so the read cannot see an unjudged
        // value. The manager's settings are value-equal to the container's
        // `PaginationSettings`: two readers of one tree, and rebinding the
        // container's changes nothing here.
        const paginationSettings = PaginationSettings.fromConfig(config.getOrFail<PaginationConfigShape>("pagination"));

        const manager = new DatabaseManager(databaseConfig, container, fallbackApplicationName, driver, paginationSettings);

        this.manager = manager;
        this.driver = driver;

        // Publish on the global accessor first so any subsequent
        // module's register/boot hook can call DB.* / db() without a
        // container round-trip. DB.bind(...) is this same accessor.
        setGlobalDatabaseManager(manager);

        const unitOfWorkSettings = UnitOfWorkSettings.fromConfig(
            databaseConfig.orm,
            databaseConfig.transactions,
            config.get<string>("app.environment") === "production"
        );

        // The Events module registered before this one, so its facade is
        // bound here. Its connection is the one path that releases domain
        // events, and the path for the events declared on a commit or a
        // transaction; connecting a second time is refused.
        const committedEventDelivery = Events.current().connectUnitOfWork();

        // The unit-of-work engine is slot-only: its consumers —
        // repositories and the base classes' commit methods — have no
        // wiring path, and no userland code names the engine, so it is
        // never registered on the container.
        setGlobalUnitOfWorkEngine(new UnitOfWorkEngine(
            unitOfWorkSettings,
            container,
            new DomainEventReleaser(committedEventDelivery)
        ));

        // The container only uses these classes as lookup tokens and
        // never calls `new` on them itself; the casts bridge the strict
        // variance on the constructor signature — the HashManager
        // registration uses the same shape.
        container.registerFrameworkSingleton(
            DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
            manager,
            "DatabaseManager"
        );

        container.registerFrameworkSingletonFactory(
            DatabaseConnection as unknown as ServiceConstructor<DatabaseConnection>,
            () => manager.connection(),
            "DatabaseConnection"
        );

        container.registerFrameworkRequestScopedFactory(
            DatabaseRequestState,
            () => new DatabaseRequestState(),
            "DatabaseRequestState"
        );
    }

    /**
     * The driver every connection this module wires runs on.
     *
     * A test SEAM, not an extension point: `PostgresDriver` is the one
     * shipped driver and userland has no business swapping it. The
     * override exists for the one boot decision that only a SERVER's
     * answer can reach — a version below the floor, which aborts the
     * boot under every `bootCheck` mode and which no supported
     * database can be made to report. An unreachable target needs no
     * seam: a refused port proves it with the real driver.
     */
    protected createDriver(): DatabaseDriver
    {
        return new PostgresDriver();
    }

    public override async boot(_container: ServiceContainer): Promise<void>
    {
        const manager = this.manager;
        const driver = this.driver;

        if (manager === null || driver === null)
        {
            // register() constructs both before boot() can run; a null
            // here means register() itself failed and the boot is
            // already aborting.
            return;
        }

        const databaseConfig = config.getOrFail<DatabaseConfigShape>("database");
        const fallbackApplicationName = config.get<string>("app.name", FALLBACK_APPLICATION_NAME);

        DatabaseFrameworkModule.rejectDrainGraceOutsideShutdownCeiling(databaseConfig);

        const checker = new DatabaseBootChecker({
            databaseConfig,
            driver,
            fallbackApplicationName,
            isProductionEnvironment: config.get<string>("app.environment") === "production",
        });

        const report = await checker.checkConfiguredConnections();
        manager.recordBootCheckReport(report);

        if (report.kind !== "checked")
        {
            return;
        }

        // The version floor is a compatibility contract: an unsupported
        // server aborts under Warn and Require alike. Reachability is
        // environment, and only Require promotes it to a boot failure.
        const firstUnsupported = report.outcomes.find((outcome) => outcome.status === "unsupported");

        if (firstUnsupported !== undefined)
        {
            throw new DatabaseBootCheckFailedError(firstUnsupported.connectionName, "unsupported", firstUnsupported.failureDetail);
        }

        if (databaseConfig.bootCheck === BootCheckMode.Require)
        {
            const firstUnreachable = report.outcomes.find((outcome) => outcome.status === "unreachable");

            if (firstUnreachable !== undefined)
            {
                throw new DatabaseBootCheckFailedError(firstUnreachable.connectionName, "unreachable", firstUnreachable.failureDetail);
            }
        }
    }

    public override async shutdown(_container: ServiceContainer, shutdownBudget?: ShutdownBudget): Promise<void>
    {
        // Drains every pool of every instantiated connection, sizing
        // the in-use grace to what remains of the shutdown budget.
        // Null when register() never completed — nothing was built to
        // tear down.
        if (this.manager !== null)
        {
            await this.manager.shutdown(shutdownBudget);
        }
    }

    /**
     * The cross-namespace half of the drain-grace validation, run here
     * because it needs the fully-merged config tree: an EXPLICIT
     * `database.shutdownDrainGraceMs` at or above the overall shutdown
     * ceiling (`app.shutdown.timeoutMs`, default applied) can never be
     * honoured — the whole sequence shares that ceiling — so it fails
     * the boot. The framework DEFAULT grace never fails this check,
     * whether it arrives by omission or written out explicitly — the
     * shipped config files state every default for readability, and a
     * value the developer did not choose may not brick a boot because
     * another namespace was legally tuned down. The drain-time budget
     * clamp absorbs that combination instead.
     */
    private static rejectDrainGraceOutsideShutdownCeiling(databaseConfig: DatabaseConfigShape): void
    {
        const configuredGraceMs = databaseConfig.shutdownDrainGraceMs;

        if (configuredGraceMs === undefined || configuredGraceMs === DatabaseManager.DEFAULT_DRAIN_IN_USE_GRACE_MS)
        {
            return;
        }

        // The `??` matters: a present-but-undefined ceiling key reports
        // found to the config lookup, which then returns undefined
        // instead of the fallback — and a comparison against undefined
        // would silently disarm this check.
        const shutdownCeilingMs = config.get<number>("app.shutdown.timeoutMs", DEFAULT_SHUTDOWN_TIMEOUT_MS)
            ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;

        if (configuredGraceMs >= shutdownCeilingMs)
        {
            throw new DatabaseConfigInvalidError(
                "database.shutdownDrainGraceMs",
                `received ${configuredGraceMs}, which cannot fit inside the overall shutdown ceiling ` +
                `app.shutdown.timeoutMs (${shutdownCeilingMs}) — the HTTP drain, module teardown and ` +
                `the logger flush all share that ceiling. Lower the grace, or raise the ceiling.`
            );
        }
    }
}
