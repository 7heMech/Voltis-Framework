import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ConfigKeyMissingError } from "@voltis/modules/Config/ConfigKeyMissingError";
import { DB } from "@voltis/modules/Database/DB";
import { DatabaseBootCheckFailedError } from "@voltis/modules/Database/Errors/DatabaseBootCheckFailedError";
import { DatabaseConfigInvalidError } from "@voltis/modules/Database/Errors/DatabaseConfigInvalidError";
import { DatabaseConfigMissingError } from "@voltis/modules/Database/Errors/DatabaseConfigMissingError";
import { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { DatabaseFrameworkModule } from "@voltis/modules/Database/DatabaseFrameworkModule";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { DatabaseNotConfiguredError } from "@voltis/modules/Database/Errors/DatabaseNotConfiguredError";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { hasGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { getGlobalUnitOfWorkEngine, hasGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { runInEndingTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { EventsFrameworkModule } from "@voltis/modules/Events/EventsFrameworkModule";
import { EventDispatcherWiringError } from "@voltis/modules/Events/Errors/EventDispatcherWiringError";
import { Events } from "@voltis/modules/Events/Events";
import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { archive } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { withEncryption } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { paginationConfig } from "@voltis/modules/Testing/Internal/Pagination/PaginationFixtureDefaults";
import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseDriver } from "@voltis/modules/Database/Drivers/DatabaseDriver";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// The boot checker reports through the Database log channel; without
// a bound logger every boot() case would fail on the missing global.
// A capturing logger (re-installed per case — the afterEach globals
// sweep resets it) keeps that reporting off the runner's output.
let capturedLogs: { readonly transport: CapturingTransport; readonly restore: () => void };

beforeEach(() =>
{
    capturedLogs = installCapturingLogger();
});

const NO_DATABASE_CONFIG: DatabaseConfigShape = {
    default: null,
    bootCheck: "off",
    connections: {},
};

/**
 * A connection entry whose target is a refused socket: port 1 on
 * loopback answers with an immediate ECONNREFUSED, so unreachable
 * boots are proven with the REAL driver in milliseconds and no
 * server. (The module constructs its own PostgresDriver internally —
 * the refused port is the sanctioned unreachable lever at this seam.)
 */
const REFUSED_PORT_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "warn",
    connections: {
        primary: {
            driver: "postgres",
            host: "127.0.0.1",
            port: 1,
            database: "never_reachable",
            username: "nobody",
        },
    },
};

/**
 * A reachable connection entry. Its target is never dialled — the
 * cases that use it run the module over a scripted driver — so the
 * host is a name, not a place.
 */
const SCRIPTED_SERVER_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "warn",
    connections: {
        primary: {
            driver: "postgres",
            host: "primary.internal",
            database: "app_db",
            username: "app_user",
        },
    },
};

/**
 * The module over a driver the test scripts. `createDriver()` is a
 * SEAM, and this subclass is its only user: the version floor aborts
 * the boot on what a server answers, which no supported database can
 * be made to say, so without it those aborts would be the module's
 * only untested lines.
 */
class ScriptedDriverDatabaseFrameworkModule extends DatabaseFrameworkModule
{
    public constructor(private readonly scriptedDriver: DatabaseDriver)
    {
        super();
    }

    protected override createDriver(): DatabaseDriver
    {
        return this.scriptedDriver;
    }
}

/** A server that answers the boot probe with the version the case is about. */
function driverReportingVersion(versionNum: string): FakeDriver
{
    return new FakeDriver({
        configureNewConnection: (connection) =>
        {
            connection.scriptResultFor("select version()", {
                rows: [{ version: "PostgreSQL 17.13 (Ubuntu 17.13-1) on aarch64-unknown-linux-gnu", version_num: versionNum }],
                affectedCount: 1,
            });
        },
    });
}

/**
 * A repository carrying the `pagination.*` tree `register()` reads —
 * the fixture defaults unless a case varies them — beside the database
 * tree when a case gives one.
 */
function installConfigTrees(databaseTreeValue?: unknown, paginationTreeValue: unknown = paginationConfig): ConfigRepository
{
    const repository = installTestConfigRepository();
    repository.set("pagination", paginationTreeValue);

    if (databaseTreeValue !== undefined)
    {
        repository.set("database", databaseTreeValue);
    }

    return repository;
}

function installDatabaseConfig(databaseConfig: DatabaseConfigShape, paginationTreeValue: unknown = paginationConfig): void
{
    installConfigTrees(databaseConfig, paginationTreeValue);
}

/** A connection entry that answers a one-row keyset page — `c1` is the hidden keyset cell a page's own projection adds. */
const PAGINATING_ENTRY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
    },
};

function paginatingDriver(): FakeDriver
{
    return new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 0, columnNames: [] });
            fakeConnection.scriptResultFor("\"archive\".\"id\" as \"c0\"", {
                rows: [{ c0: 1, c1: 1 }, { c0: 2, c1: 2 }],
                affectedCount: 2,
                columnNames: ["c0", "c1"],
            });
        },
    });
}

const notes = table("notes", { id: serial().primaryKey(), body: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

/** A server whose every statement answers the same two notes, so a read through the unit of work tracks two objects. */
function twoNotesDriver(): FakeDriver
{
    return new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            fakeConnection.scriptDefaultResult({
                rows: [{ c0: 1, c1: "first" }, { c0: 2, c1: "second" }],
                affectedCount: 2,
                columnNames: ["c0", "c1"],
            });
        },
    });
}

/**
 * A container with the Events module registered, as every boot
 * registers it before this one: the Database module's register()
 * connects the unit of work to its dispatcher.
 */
function containerWithEvents(): ServiceContainer
{
    const container = createTestServiceContainer();

    new EventsFrameworkModule().register(container);

    return container;
}

/** Registers the module over the two-notes server, with `app.environment` set as given. */
function registeredOverTwoNotes(databaseConfig: DatabaseConfigShape, environment: string): void
{
    installConfigTrees(databaseConfig).set("app", { environment: environment });
    new ScriptedDriverDatabaseFrameworkModule(twoNotesDriver()).register(containerWithEvents());
}

/** The contexts of the warnings written on the Database channel, after the logger has drained. */
async function databaseWarningContexts(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    await flushTestLogger();

    return capturedLogs.transport.records()
        .filter((record) => record.channel === "Database" && record.level === LogLevel.WARN)
        .map((record) => record.context);
}

function registeredModule(databaseConfig: DatabaseConfigShape): {
    module: DatabaseFrameworkModule;
    container: ServiceContainer;
}
{
    installDatabaseConfig(databaseConfig);

    const module = new DatabaseFrameworkModule();
    const container = containerWithEvents();
    module.register(container);

    return { module, container };
}

function registeredScriptedModule(
    databaseConfig: DatabaseConfigShape,
    driver: DatabaseDriver,
    paginationTreeValue: unknown = paginationConfig
): {
    module: DatabaseFrameworkModule;
    container: ServiceContainer;
}
{
    installDatabaseConfig(databaseConfig, paginationTreeValue);

    const module = new ScriptedDriverDatabaseFrameworkModule(driver);
    const container = containerWithEvents();

    module.register(container);

    return { module, container };
}

async function captureBootError(module: DatabaseFrameworkModule, container: ServiceContainer): Promise<unknown>
{
    try
    {
        await module.boot(container);
    }
    catch (thrown)
    {
        return thrown;
    }

    return null;
}

function captureRegisterError(databaseTreeValue?: unknown): unknown
{
    installConfigTrees(databaseTreeValue);

    try
    {
        new DatabaseFrameworkModule().register(containerWithEvents());
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected register() to throw, but it completed");
}

describe("DatabaseFrameworkModule integration", () => {
    afterEach(() =>
    {
        capturedLogs.restore();
        clearGlobalConfigState();
        resetFrameworkGlobals();
    });

    describe("register() — required keys fail loud, in declaration order", () => {
        test("a wholly absent database.* tree names database.default — the missing config/database.ts case", () => {
            const error = captureRegisterError();

            expect(error).toBeInstanceOf(DatabaseConfigMissingError);
            expect((error as DatabaseConfigMissingError).missingKey).toBe("database.default");
            expect((error as Error).message).toContain("config/database.ts");
        });

        test("each later required key is validated individually", () => {
            const missingConnections = captureRegisterError({ default: null });
            expect(missingConnections).toBeInstanceOf(DatabaseConfigMissingError);
            expect((missingConnections as DatabaseConfigMissingError).missingKey).toBe("database.connections");

            const missingBootCheck = captureRegisterError({ default: null, connections: {} });
            expect(missingBootCheck).toBeInstanceOf(DatabaseConfigMissingError);
            expect((missingBootCheck as DatabaseConfigMissingError).missingKey).toBe("database.bootCheck");
        });

        test("a present-but-invalid tree propagates the validator's DatabaseConfigInvalidError", () => {
            const error = captureRegisterError({
                default: "primary",
                bootCheck: "warn",
                connections: {
                    primary: { driver: "mysql" as never, host: "h", database: "d", username: "u" },
                },
            });

            expect(error).toBeInstanceOf(DatabaseConfigInvalidError);
            expect((error as Error).message).toContain("'postgres' is the only supported driver");
        });
    });

    describe("register() — the wired surfaces", () => {
        test("success binds the global accessor, so DB.* and db() reach the same manager the container holds", async () => {
            const { container } = registeredModule(NO_DATABASE_CONFIG);

            expect(hasGlobalDatabaseManager()).toBe(true);

            const resolvedManager = await container.resolve(DatabaseManager);
            expect(DB.current()).toBe(resolvedManager);
        });

        test("DatabaseManager resolves as a singleton — the same instance every time", async () => {
            const { container } = registeredModule(NO_DATABASE_CONFIG);

            expect(await container.resolve(DatabaseManager)).toBe(await container.resolve(DatabaseManager));
        });

        test("the DatabaseConnection factory is LAZY — under default: null it throws at RESOLVE time, not register time", async () => {
            const { container } = registeredModule(NO_DATABASE_CONFIG);

            // register() completed — the no-database state is legal.
            // Asking for the default connection is what contradicts it.
            await expect(container.resolve(DatabaseConnection)).rejects.toBeInstanceOf(DatabaseNotConfiguredError);
        });

        test("with a default configured, the resolved DatabaseConnection IS the manager's cached default", async () => {
            const { container } = registeredModule(REFUSED_PORT_CONFIG);

            const resolvedConnection = await container.resolve(DatabaseConnection);
            const manager = await container.resolve(DatabaseManager);

            expect(resolvedConnection).toBe(manager.connection());
        });

        test("DatabaseRequestState is request-scoped — memoised within a store, distinct across stores", async () => {
            const { container } = registeredModule(NO_DATABASE_CONFIG);

            const firstFrameStore = new RequestScopedInstanceStore();
            const secondFrameStore = new RequestScopedInstanceStore();

            const firstInstance = await container.resolve(DatabaseRequestState, firstFrameStore);
            const repeatInstance = await container.resolve(DatabaseRequestState, firstFrameStore);
            const otherFrameInstance = await container.resolve(DatabaseRequestState, secondFrameStore);

            expect(repeatInstance).toBe(firstInstance);
            expect(otherFrameInstance).not.toBe(firstInstance);
        });
    });

    describe("register() — the unit-of-work engine", () => {
        test("success binds the engine's slot, and the engine is never registered on the container, which only the framework names", () => {
            const { container } = registeredModule(NO_DATABASE_CONFIG);

            expect(hasGlobalUnitOfWorkEngine()).toBe(true);
            expect(getGlobalUnitOfWorkEngine()).toBeInstanceOf(UnitOfWorkEngine);
            expect(container.has(UnitOfWorkEngine)).toBe(false);
            expect(container.has("UnitOfWorkEngine")).toBe(false);
            // The control: the module's registrations are visible this way.
            expect(container.has(DatabaseManager)).toBe(true);
        });

        test("register() connects the unit of work to the Events module's dispatcher, through its facade, once", () => {
            registeredModule(NO_DATABASE_CONFIG);

            // The one connection is taken: a second, from anywhere, is refused,
            // so nothing but the unit of work can release a domain event.
            let refusal: unknown = null;

            try
            {
                Events.current().connectUnitOfWork();
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(EventDispatcherWiringError);
            expect((refusal as EventDispatcherWiringError).reason).toBe("unit-of-work-already-connected");
        });

        test("register() without the Events module registered first fails loud, naming the Events facade, and binds no engine", () => {
            installDatabaseConfig(NO_DATABASE_CONFIG);

            let refusal: unknown = null;

            try
            {
                new DatabaseFrameworkModule().register(createTestServiceContainer());
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(GlobalServiceNotBoundError);
            expect((refusal as Error).message).toContain("Events.* / events() / EventDispatcher");
            expect(hasGlobalUnitOfWorkEngine()).toBe(false);
        });

        test("an invalid orm block fails register() before either slot is bound", () => {
            const error = captureRegisterError({ ...NO_DATABASE_CONFIG, orm: { trackedObjectWarningThreshold: 0 } });

            expect(error).toBeInstanceOf(DatabaseConfigInvalidError);
            expect((error as DatabaseConfigInvalidError).configKeyPath).toBe("database.orm.trackedObjectWarningThreshold");
            expect(hasGlobalUnitOfWorkEngine()).toBe(false);
            expect(hasGlobalDatabaseManager()).toBe(false);
        });

        test("the engine warns at the orm block's tracking threshold", async () => {
            registeredOverTwoNotes({ ...SCRIPTED_SERVER_CONFIG, bootCheck: "off", orm: { trackedObjectWarningThreshold: 1 } }, "local");

            await runInEndingTestRequestScope(async () =>
            {
                await new NoteRepository().all();
            });

            expect((await databaseWarningContexts()).filter((context) => "trackedObjectCount" in context))
                .toEqual([{ trackedObjectCount: 2, threshold: 1 }]);
        });

        test.each([
            ["production", false, false],
            ["production", true, true],
            ["local", false, true],
        ] as const)("app.environment %s with warnUnstagedChangesInProduction %p reports an unstaged change at the scope's end: %p", async (environment, warnUnstagedChangesInProduction, isReported) => {
            registeredOverTwoNotes({ ...SCRIPTED_SERVER_CONFIG, bootCheck: "off", orm: { warnUnstagedChangesInProduction } }, environment);

            await runInEndingTestRequestScope(async () =>
            {
                const [firstNote] = await new NoteRepository().all();

                firstNote!.body = "edited";
            });

            const unstagedReports = (await databaseWarningContexts()).filter((context) => "changedObjectCount" in context);

            expect(unstagedReports).toEqual(isReported ? [{ changedObjectCount: 1, changedObjectsByTable: { notes: 1 } }] : []);
        });

        test.each([
            ["absent, so its callbacks log a failure", undefined, false],
            ["throw", AfterCommitHookFailureMode.Throw, true],
        ] as const)("the engine's own callbacks follow database.transactions.afterCommitHookFailure — %s", async (_, afterCommitHookFailure, rejects) => {
            const failure = new Error("The callback failed.");

            registeredModule({ ...NO_DATABASE_CONFIG, ...(afterCommitHookFailure === undefined ? {} : { transactions: { afterCommitHookFailure } }) });

            const commitFailure = await runInEndingTestRequestScope(async () =>
            {
                getGlobalUnitOfWorkEngine().afterCommit(() =>
                {
                    throw failure;
                });

                return await getGlobalUnitOfWorkEngine().commit().then(() => null, (thrown: unknown) => thrown);
            });

            if (rejects)
            {
                expect(commitFailure).toBeInstanceOf(AfterCommitHookError);
                expect((commitFailure as AfterCommitHookError).cause).toBe(failure);
            }
            else
            {
                expect(commitFailure).toBeNull();
            }
        });
    });

    describe("boot() — the liveness check per mode", () => {
        test("warn mode continues past a refused target and records the unreachable outcome on the manager", async () => {
            const { module, container } = registeredModule(REFUSED_PORT_CONFIG);

            await module.boot(container);

            const manager = await container.resolve(DatabaseManager);
            const report = manager.bootCheckReport();

            expect(report?.kind).toBe("checked");

            const outcome = report?.kind === "checked" ? report.outcomes[0] : null;
            expect(outcome).toMatchObject({ connectionName: "primary", status: "unreachable" });
        });

        test("require mode promotes the same unreachable target to a boot-aborting DatabaseBootCheckFailedError", async () => {
            const { module, container } = registeredModule({ ...REFUSED_PORT_CONFIG, bootCheck: "require" });

            let observedFailure: unknown = null;

            try
            {
                await module.boot(container);
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(DatabaseBootCheckFailedError);
            expect((observedFailure as DatabaseBootCheckFailedError).connectionName).toBe("primary");
            expect((observedFailure as Error).message).toContain("'database.bootCheck' is \"require\"");
        });

        test("off mode records check-off without opening a socket", async () => {
            const { module, container } = registeredModule({ ...REFUSED_PORT_CONFIG, bootCheck: "off" });

            await module.boot(container);

            const manager = await container.resolve(DatabaseManager);
            expect(manager.bootCheckReport()).toEqual({ kind: "check-off", connectionNames: ["primary"] });
        });
    });


    describe("boot() — the version floor aborts under every mode that runs the check", () => {
        test.each([
            ["warn", "warn"],
            ["require", "require"],
        ])("%s mode aborts on a server below the floor — compatibility is not a matter of policy", async (_label, bootCheck) => {
            const { module, container } = registeredScriptedModule(
                { ...SCRIPTED_SERVER_CONFIG, bootCheck: bootCheck as DatabaseConfigShape["bootCheck"] },
                driverReportingVersion("170013")
            );
            const failure = await captureBootError(module, container);

            expect(failure).toBeInstanceOf(DatabaseBootCheckFailedError);
            expect((failure as DatabaseBootCheckFailedError).reason).toBe("unsupported");
            expect((failure as DatabaseBootCheckFailedError).connectionName).toBe("primary");
            expect((failure as Error).message).toContain("aborts under every 'database.bootCheck' mode that runs the check");
        });

        test("a server whose version cannot be read aborts the same way — an unreadable version is not a supported one", async () => {
            const { module, container } = registeredScriptedModule(
                SCRIPTED_SERVER_CONFIG,
                driverReportingVersion("eighteen")
            );
            const failure = await captureBootError(module, container);

            expect(failure).toBeInstanceOf(DatabaseBootCheckFailedError);
            expect((failure as DatabaseBootCheckFailedError).reason).toBe("unsupported");
            expect((failure as Error).message).toContain("reported no parseable server_version_num");
        });

        test("the outcome is recorded on the manager BEFORE the abort, so the status box can still name what was found", async () => {
            const { module, container } = registeredScriptedModule(
                SCRIPTED_SERVER_CONFIG,
                driverReportingVersion("170013")
            );

            await captureBootError(module, container);

            const manager = await container.resolve(DatabaseManager);
            const report = manager.bootCheckReport();

            expect(report?.kind).toBe("checked");
            expect(report?.kind === "checked" ? report.outcomes[0] : null).toMatchObject({
                connectionName: "primary",
                status: "unsupported",
                serverVersionNum: 170013,
            });
        });

        test("a server at the floor boots clean — the abort above is the floor firing, not the scripted driver failing", async () => {
            const { module, container } = registeredScriptedModule(
                SCRIPTED_SERVER_CONFIG,
                driverReportingVersion("180000")
            );

            expect(await captureBootError(module, container)).toBeNull();

            const manager = await container.resolve(DatabaseManager);
            const report = manager.bootCheckReport();

            expect(report?.kind === "checked" ? report.outcomes[0].status : null).toBe("connected");
        });

        test("off mode boots an unsupported server clean — only the probe finds the floor, and off skips the probe", async () => {
            // The documented consequence of turning the check off: the
            // floor is a compatibility contract the probe enforces, so
            // opting out of the probe opts out of the contract.
            const { module, container } = registeredScriptedModule(
                { ...SCRIPTED_SERVER_CONFIG, bootCheck: "off" },
                driverReportingVersion("170013")
            );

            expect(await captureBootError(module, container)).toBeNull();

            const manager = await container.resolve(DatabaseManager);

            expect(manager.bootCheckReport()).toEqual({ kind: "check-off", connectionNames: ["primary"] });
        });
    });

    describe("boot() — the drain grace versus the shutdown ceiling", () => {
        // The cross-namespace half of the drain-grace validation: an
        // EXPLICIT database.shutdownDrainGraceMs that cannot fit inside
        // app.shutdown.timeoutMs fails the boot; the framework DEFAULT
        // never does — a default may not brick a boot because another
        // namespace was legally tuned down (the drain-time clamp
        // absorbs that combination instead).

        function registeredModuleWithShutdownCeiling(
            databaseConfig: DatabaseConfigShape,
            shutdownTimeoutMs?: number
        ): { module: DatabaseFrameworkModule; container: ServiceContainer }
        {
            const repository = installConfigTrees(databaseConfig);

            if (shutdownTimeoutMs !== undefined)
            {
                repository.set("app", { shutdown: { timeoutMs: shutdownTimeoutMs } });
            }

            const module = new DatabaseFrameworkModule();
            const container = containerWithEvents();
            module.register(container);

            return { module, container };
        }

        test("an explicit grace AT the configured ceiling fails the boot naming both keys", async () => {
            const { module, container } = registeredModuleWithShutdownCeiling(
                { ...NO_DATABASE_CONFIG, shutdownDrainGraceMs: 8_000 },
                8_000
            );

            let observedFailure: unknown = null;

            try
            {
                await module.boot(container);
            }
            catch (bootFailure)
            {
                observedFailure = bootFailure;
            }

            expect(observedFailure).toBeInstanceOf(DatabaseConfigInvalidError);
            const configFailure = observedFailure as DatabaseConfigInvalidError;
            expect(configFailure.configKeyPath).toBe("database.shutdownDrainGraceMs");
            expect(configFailure.message).toContain("app.shutdown.timeoutMs (8000)");
            expect(configFailure.message).toContain("Lower the grace, or raise the ceiling");
        });

        test("an explicit grace at the DEFAULT ceiling fails the same way when app.shutdown is untouched", async () => {
            const { module, container } = registeredModuleWithShutdownCeiling(
                { ...NO_DATABASE_CONFIG, shutdownDrainGraceMs: 30_000 }
            );

            await expect(module.boot(container)).rejects.toBeInstanceOf(DatabaseConfigInvalidError);
        });

        test("an explicit grace inside the ceiling boots clean", async () => {
            const { module, container } = registeredModuleWithShutdownCeiling(
                { ...NO_DATABASE_CONFIG, shutdownDrainGraceMs: 5_000 },
                20_000
            );

            await module.boot(container);
        });

        test("the framework DEFAULT grace never fails this check — a tuned-down ceiling boots clean without the setting", async () => {
            // Default grace (5000) exceeds this ceiling (3000), but the
            // config never SET a grace — the runtime clamp owns this
            // combination, never a boot failure.
            const { module, container } = registeredModuleWithShutdownCeiling(NO_DATABASE_CONFIG, 3_000);

            await module.boot(container);
        });

        test("an EXPLICIT grace equal to the framework default is treated as the default — a tuned-down ceiling boots clean with it written out", async () => {
            // Regression: the shipped config files state every default
            // explicitly for readability, so `shutdownDrainGraceMs:
            // 5_000` written out must behave exactly like an omitted
            // key. When the check compared any explicit value against
            // the ceiling, a scaffolded app plus a legally tuned-down
            // APP_SHUTDOWN_TIMEOUT_MS failed the boot over a number
            // the developer never chose.
            const { module, container } = registeredModuleWithShutdownCeiling(
                { ...NO_DATABASE_CONFIG, shutdownDrainGraceMs: DatabaseManager.DEFAULT_DRAIN_IN_USE_GRACE_MS },
                DatabaseManager.DEFAULT_DRAIN_IN_USE_GRACE_MS
            );

            await module.boot(container);
        });

        test("a NON-default explicit grace keeps the rejection — writing out the default is exempt, choosing a value is not", async () => {
            const { module, container } = registeredModuleWithShutdownCeiling(
                { ...NO_DATABASE_CONFIG, shutdownDrainGraceMs: 4_999 },
                4_000
            );

            await expect(module.boot(container)).rejects.toBeInstanceOf(DatabaseConfigInvalidError);
        });

        test("a present-but-undefined ceiling key still arms the check against the DEFAULT ceiling — a comparison against undefined must not disarm it", async () => {
            // Regression: the config lookup reports found for a
            // present-but-undefined key and returns undefined instead
            // of the fallback — and `grace >= undefined` is false, so
            // the check silently no-opped for exactly the config shape
            // a stray `timeoutMs: env("...")` produces.
            const repository = installConfigTrees({ ...NO_DATABASE_CONFIG, shutdownDrainGraceMs: 40_000 });
            repository.set("app", { shutdown: { timeoutMs: undefined } });

            const module = new DatabaseFrameworkModule();
            const container = containerWithEvents();
            module.register(container);

            await expect(module.boot(container)).rejects.toBeInstanceOf(DatabaseConfigInvalidError);
        });
    });

    describe("register() — the pagination tree", () => {
        test("a valid database tree with no pagination tree fails loud with ConfigKeyMissingError naming pagination — the read never sees an unjudged tree, because the Pagination module registers first", () => {
            const repository = installTestConfigRepository();
            repository.set("database", NO_DATABASE_CONFIG);

            let capturedError: unknown = null;

            try
            {
                new DatabaseFrameworkModule().register(containerWithEvents());
            }
            catch (thrown)
            {
                capturedError = thrown;
            }

            expect(capturedError).toBeInstanceOf(ConfigKeyMissingError);
            expect((capturedError as Error).message).toContain("pagination");
        });

        test("the database tree is judged before the pagination tree is read — a missing database key is still DatabaseConfigMissingError with no pagination tree present", () => {
            installTestConfigRepository();

            expect(() => new DatabaseFrameworkModule().register(containerWithEvents())).toThrow(DatabaseConfigMissingError);
        });

        test("pagination.cursor reaches every connection's cursor codec — plain in the tree mints a cursor that is base64url of its own JSON", async () => {
            const { container } = registeredScriptedModule(PAGINATING_ENTRY_CONFIG, paginatingDriver(), { ...paginationConfig, cursor: "plain" });
            const manager = await container.resolve(DatabaseManager);
            const page = await manager.connection().from(archive).select(archive.id).paginate({ size: 1 });

            expect(page.hasNext).toBe(true);
            expect(Buffer.from(page.nextCursor as string, "base64url").toString("utf8")).toContain("\"fingerprint\"");
        });

        test("pagination.defaultSize reaches every connection's request reader — a request naming no size gets the tree's default", async () => {
            const { container } = registeredScriptedModule(PAGINATING_ENTRY_CONFIG, paginatingDriver(), { ...paginationConfig, cursor: "plain", defaultSize: 7 });
            const manager = await container.resolve(DatabaseManager);
            const page = await manager.connection().from(archive).select(archive.id).paginate(testRequest(new Request("https://voltis.test/archive")));

            expect(page.size).toBe(7);
        });

        test("pagination.maxLinkWindow reaches every connection's request reader — a numbered page's urlRange() is bounded by the tree's ceiling", async () => {
            const { container } = registeredScriptedModule(PAGINATING_ENTRY_CONFIG, paginatingDriver(), { ...paginationConfig, cursor: "plain", maxLinkWindow: 3 });
            const manager = await container.resolve(DatabaseManager);
            const page = await manager.connection().from(archive).select(archive.id).paginateByOffset(testRequest(new Request("https://voltis.test/archive")));

            expect(page.urlRange(1, 3)).toHaveLength(3);
            expect(() => page.urlRange(1, 4)).toThrow("past the 3 that maxLinkWindow allows");
        });

        test("the shipped default — encrypted — reaches the codec too: the same page mints a cursor whose payload is not readable", async () => {
            const { container } = registeredScriptedModule(PAGINATING_ENTRY_CONFIG, paginatingDriver());
            withEncryption(container);
            const manager = await container.resolve(DatabaseManager);
            const page = await manager.connection().from(archive).select(archive.id).paginate({ size: 1 });

            expect(page.hasNext).toBe(true);
            expect(Buffer.from(page.nextCursor as string, "base64url").toString("utf8")).not.toContain("fingerprint");
        });
    });

    describe("lifecycle guards", () => {
        test("when register() failed, boot() and shutdown() are clean no-ops — the boot is already aborting", async () => {
            installTestConfigRepository();

            const module = new DatabaseFrameworkModule();
            const container = containerWithEvents();

            expect(() => module.register(container)).toThrow(DatabaseConfigMissingError);

            await module.boot(container);
            await module.shutdown(container);
        });

        test("shutdown() drains through the manager and leaves an honest report", async () => {
            const { module, container } = registeredModule(NO_DATABASE_CONFIG);

            await module.shutdown(container);

            const manager = await container.resolve(DatabaseManager);
            expect(manager.shutdownReport()).toMatchObject({
                drainedPoolCount: 0,
                forceClosedCount: 0,
                rejectedWaiterCount: 0,
            });
        });
    });

    describe("minification safety", () => {
        test("the module carries its displayName for shutdown diagnostics", () => {
            expect(DatabaseFrameworkModule.displayName).toBe("DatabaseFrameworkModule");
        });
    });
});
