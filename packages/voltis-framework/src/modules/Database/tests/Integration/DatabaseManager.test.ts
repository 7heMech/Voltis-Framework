import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { DatabaseClosedError } from "@voltis/modules/Database/Errors/DatabaseClosedError";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseNotConfiguredError } from "@voltis/modules/Database/Errors/DatabaseNotConfiguredError";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { PoolClosedError } from "@voltis/modules/Database/Errors/PoolClosedError";
import { UnknownConnectionError } from "@voltis/modules/Database/Errors/UnknownConnectionError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import {
    CapturingTransport,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { BootCheckReport } from "@voltis/modules/Database/Types/BootCheckReport";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

let capturedLogs: { transport: CapturingTransport; restore: () => void };

beforeEach(() => {
    capturedLogs = installCapturingLogger();
    // The default test logger floors at INFO; the shutdown narrative's
    // always-present line is DEBUG, so this suite lowers both floors
    // to capture it.
    getGlobalLogger().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);
});

afterEach(() => {
    capturedLogs.restore();
});

const SINGLE_ENTRY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
    },
};

const TWO_ENTRY_CONFIG_WITHOUT_GRACE: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
        analytics: { driver: "postgres", host: "analytics.internal", database: "events", username: "reader" },
    },
};

const SPLIT_ENTRY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: {
            driver: "postgres",
            host: "primary.internal",
            database: "app_db",
            username: "app_user",
            read: { host: "replica.internal" },
        },
    },
};

type ManagerHarness = {
    readonly manager: DatabaseManager;
    readonly driver: FakeDriver;
    readonly readConnections: FakeDriverConnection[];
    readonly writeConnections: FakeDriverConnection[];
};

function buildManagerHarness(
    databaseConfig: DatabaseConfigShape,
    options: { executeLatencyMs?: number } = {}
): ManagerHarness
{
    const readConnections: FakeDriverConnection[] = [];
    const writeConnections: FakeDriverConnection[] = [];

    const driver = new FakeDriver({
        connectionOptions: { executeLatencyMs: options.executeLatencyMs ?? 0 },
        configureNewConnection: (connection, target) =>
        {
            if (target.side === "read")
            {
                readConnections.push(connection);
            }
            else
            {
                writeConnections.push(connection);
            }
        },
    });

    const container = createTestServiceContainer();
    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    const manager = new DatabaseManager(databaseConfig, container, "fallback-app", driver, makePaginationSettings());

    return { manager, driver, readConnections, writeConnections };
}

async function databaseRecords(): Promise<readonly LogRecord[]>
{
    await flushTestLogger();

    return capturedLogs.transport.records().filter((record) => record.channel === "Database");
}

describe("DatabaseManager", () => {
    describe("lazy construction", () => {
        test("neither construction nor connection() touches the driver — the first query does", async () => {
            const { manager, driver } = buildManagerHarness(SINGLE_ENTRY_CONFIG);

            expect(driver.recordedResolutions).toHaveLength(0);

            const connection = manager.connection();

            expect(driver.recordedResolutions).toHaveLength(0);
            expect(driver.openedConnections).toHaveLength(0);

            await connection.select("select 1");

            expect(driver.recordedResolutions).toHaveLength(1);
            expect(driver.openedConnections).toHaveLength(1);
        });
    });

    describe("connection cache", () => {
        test("the default and its explicit name share ONE cached DatabaseConnection", () => {
            const { manager } = buildManagerHarness(SINGLE_ENTRY_CONFIG);

            expect(manager.connection()).toBe(manager.connection());
            expect(manager.connection("primary")).toBe(manager.connection());
        });
    });

    describe("name resolution failures", () => {
        test("an unknown name fails listing what IS configured", () => {
            const { manager } = buildManagerHarness(SINGLE_ENTRY_CONFIG);

            let observedFailure: unknown = null;

            try
            {
                manager.connection("anlaytics");
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(UnknownConnectionError);
            expect((observedFailure as UnknownConnectionError).message)
                .toContain("No database connection named 'anlaytics'");
            expect((observedFailure as UnknownConnectionError).message).toContain("Configured connections: primary.");
        });

        test("a null default rejects the DEFAULT accessor — but a named connection still works", async () => {
            const { manager } = buildManagerHarness({
                default: null,
                bootCheck: "off",
                connections: SINGLE_ENTRY_CONFIG.connections,
            });

            expect(() => manager.connection()).toThrow(DatabaseNotConfiguredError);

            const namedConnection = manager.connection("primary");
            await expect(namedConnection.select("select 1")).resolves.toEqual([]);
        });

        test("configuredConnectionNames reports the declared names in config order", () => {
            const { manager } = buildManagerHarness(SPLIT_ENTRY_CONFIG);

            expect(manager.configuredConnectionNames()).toEqual(["primary"]);
        });
    });

    describe("split entries", () => {
        test("a split entry wires two pools: reads land on the read side, writes on the write side", async () => {
            const harness = buildManagerHarness(SPLIT_ENTRY_CONFIG);
            const connection = harness.manager.connection();

            await connection.select("select 1");
            await connection.insert("insert into t (a) values (1)");

            expect(harness.readConnections).toHaveLength(1);
            expect(harness.writeConnections).toHaveLength(1);
            expect(harness.readConnections[0].executedStatements.map((statement) => statement.text))
                .toEqual(["select 1"]);
            expect(harness.writeConnections[0].executedStatements.map((statement) => statement.text))
                .toEqual(["insert into t (a) values (1)"]);

            const stats = connection.stats();
            expect(stats.read).not.toBe(null);
            expect(stats.write.createdTotal).toBe(1);
        });

        test("a single-pool entry reports read: null in its stats", async () => {
            const { manager } = buildManagerHarness(SINGLE_ENTRY_CONFIG);

            expect(manager.connection().stats().read).toBe(null);
        });
    });

    describe("sticky wiring", () => {
        test("sticky defaults ON when the entry omits it — a framed write pulls later reads onto the write side", async () => {
            const harness = buildManagerHarness(SPLIT_ENTRY_CONFIG);
            const connection = harness.manager.connection();

            await runInTestRequestScope(async () =>
            {
                await connection.insert("insert into t (a) values (1)");
                await connection.select("select after write");
            });

            // The read side was never touched: the sticky default
            // routed the framed read onto the write pool.
            expect(harness.readConnections).toHaveLength(0);
            expect(harness.writeConnections).toHaveLength(1);
            expect(harness.writeConnections[0].executedStatements.map((statement) => statement.text))
                .toEqual(["insert into t (a) values (1)", "select after write"]);
        });

        test("sticky: false is honoured — the framed read goes to the read side even straight after a write", async () => {
            const stickyOffConfig: DatabaseConfigShape = {
                default: "primary",
                bootCheck: "off",
                connections: {
                    primary: { ...SPLIT_ENTRY_CONFIG.connections["primary"], sticky: false },
                },
            };
            const harness = buildManagerHarness(stickyOffConfig);
            const connection = harness.manager.connection();

            await runInTestRequestScope(async () =>
            {
                await connection.insert("insert into t (a) values (1)");
                await connection.select("select after write");
            });

            expect(harness.readConnections).toHaveLength(1);
            expect(harness.readConnections[0].executedStatements.map((statement) => statement.text))
                .toEqual(["select after write"]);
        });
    });

    describe("slow-query threshold plumbing", () => {
        test("a configured logging.slowQueryMs reaches the connection — a slow statement logs ONE Database-channel warning", async () => {
            const slowLoggingConfig: DatabaseConfigShape = { ...SINGLE_ENTRY_CONFIG, logging: { slowQueryMs: 1 } };
            const { manager } = buildManagerHarness(slowLoggingConfig, { executeLatencyMs: 8 });

            await manager.connection().select("select slowly");

            const slowQueryWarnings = (await databaseRecords()).filter(
                (record) => record.level === LogLevel.WARN && record.message.includes("Slow query on 'primary'")
            );

            expect(slowQueryWarnings).toHaveLength(1);
            expect(slowQueryWarnings[0].message).toContain("(threshold 1ms)");
            expect(slowQueryWarnings[0].context["sql"]).toBe("select slowly");
        });

        test("with logging omitted the threshold stays off — the same slow statement logs nothing", async () => {
            const { manager } = buildManagerHarness(SINGLE_ENTRY_CONFIG, { executeLatencyMs: 8 });

            await manager.connection().select("select slowly");

            const records = await databaseRecords();
            expect(records.some((record) => record.message.includes("Slow query"))).toBe(false);
        });
    });

    describe("replica fan-out through the manager", () => {
        test("the side config is merged per PHYSICAL creation — successive creations sample every replica host", async () => {
            const replicaConfig: DatabaseConfigShape = {
                default: "primary",
                bootCheck: "off",
                connections: {
                    primary: {
                        driver: "postgres",
                        host: "primary.internal",
                        database: "app_db",
                        username: "app_user",
                        read: { hosts: ["replica-one.internal", "replica-two.internal"] },
                    },
                },
            };
            const harness = buildManagerHarness(replicaConfig);
            const readView = harness.manager.connection().read;

            // Each iteration kills the freshly created read connection
            // so the next select is forced into a new physical
            // creation — 20 creations, each with its own fresh merge.
            for (let creationIndex = 0; creationIndex < 20; creationIndex += 1)
            {
                await readView.select("select 1");
                harness.readConnections[harness.readConnections.length - 1].simulateDeath();
            }

            const readResolutions = harness.driver.recordedResolutions.filter(
                (resolution) => resolution.side === "read"
            );
            const sampledHosts = new Set(readResolutions.map((resolution) => resolution.configuration.host));

            expect(readResolutions).toHaveLength(20);
            expect(sampledHosts).toEqual(new Set(["replica-one.internal", "replica-two.internal"]));
        });
    });

    describe("maintenance reporting", () => {
        test("a pool maintenance failure lands as a Database-channel warning naming the pool", async () => {
            const closeFailure = new Error("teardown refused");
            const harness = buildManagerHarness(SINGLE_ENTRY_CONFIG);
            const connection = harness.manager.connection();

            await connection.select("select 1");
            harness.writeConnections[0].simulateDeath();
            harness.writeConnections[0].scriptCloseFailure(closeFailure);

            // The next checkout heals past the dead connection; its
            // failing close is maintenance with no waiting caller.
            await connection.select("select 2");

            const maintenanceWarnings = (await databaseRecords()).filter(
                (record) => record.level === LogLevel.WARN
                    && record.message.includes("Pool maintenance on 'primary' (write) hit a failure.")
            );

            expect(maintenanceWarnings).toHaveLength(1);
            expect(maintenanceWarnings[0].context["error"]).toBe("teardown refused");
        });
    });

    describe("shutdown", () => {
        test("shutdown drains every instantiated pool and reports totals — a split entry drains two", async () => {
            const harness = buildManagerHarness(SPLIT_ENTRY_CONFIG);
            const connection = harness.manager.connection();

            await connection.select("select 1");
            await connection.insert("insert into t (a) values (1)");

            await harness.manager.shutdown();

            const report = harness.manager.shutdownReport();
            expect(report).toMatchObject({
                drainedPoolCount: 2,
                forceClosedCount: 0,
                rejectedWaiterCount: 0,
            });
            expect(report?.durationMs).toBeGreaterThanOrEqual(0);
            expect(harness.readConnections[0].closeCount).toBe(1);
            expect(harness.writeConnections[0].closeCount).toBe(1);

            const debugRecords = (await databaseRecords()).filter(
                (record) => record.message.includes("Database shutdown complete — 2 pool(s) drained.")
            );
            expect(debugRecords).toHaveLength(1);
        });

        test("shutdown is idempotent — the second call changes neither the report nor the log", async () => {
            const harness = buildManagerHarness(SINGLE_ENTRY_CONFIG);
            await harness.manager.connection().select("select 1");

            await harness.manager.shutdown();
            const firstReport = harness.manager.shutdownReport();

            await harness.manager.shutdown();

            expect(harness.manager.shutdownReport()).toBe(firstReport);

            const debugRecords = (await databaseRecords()).filter(
                (record) => record.message.includes("Database shutdown complete")
            );
            expect(debugRecords).toHaveLength(1);
        });

        test("with nothing instantiated the report is an honest zero — and the debug line still tells the story", async () => {
            const harness = buildManagerHarness(SINGLE_ENTRY_CONFIG);

            await harness.manager.shutdown();

            expect(harness.manager.shutdownReport()).toMatchObject({
                drainedPoolCount: 0,
                forceClosedCount: 0,
                rejectedWaiterCount: 0,
            });

            const debugRecords = (await databaseRecords()).filter(
                (record) => record.message.includes("Database shutdown complete — 0 pool(s) drained.")
            );
            expect(debugRecords).toHaveLength(1);
        });

        test("stragglers get a warning ONLY when the drain turned callers away — and in-flight work still comes home clean", async () => {
            const tinyPoolConfig: DatabaseConfigShape = {
                default: "primary",
                bootCheck: "off",
                connections: {
                    primary: {
                        driver: "postgres",
                        host: "primary.internal",
                        database: "app_db",
                        username: "app_user",
                        pool: { max: 1 },
                    },
                },
            };
            const harness = buildManagerHarness(tinyPoolConfig, { executeLatencyMs: 30 });
            const connection = harness.manager.connection();

            const inFlightSelect = connection.select("select in flight");
            const queuedSelectOutcome = connection.select("select queued").then(
                () => "resolved" as const,
                (rejection: unknown) => rejection
            );
            await Bun.sleep(5);

            await harness.manager.shutdown();

            // The in-flight statement finished inside the grace and
            // came home; the queued one was turned away at the door.
            await expect(inFlightSelect).resolves.toEqual([]);
            expect(await queuedSelectOutcome).toBeInstanceOf(PoolClosedError);

            expect(harness.manager.shutdownReport()).toMatchObject({
                drainedPoolCount: 1,
                rejectedWaiterCount: 1,
                forceClosedCount: 0,
            });

            const stragglerWarnings = (await databaseRecords()).filter(
                (record) => record.level === LogLevel.WARN && record.message.includes("Draining the 'primary' (write) pool")
            );
            expect(stragglerWarnings).toHaveLength(1);
            expect(stragglerWarnings[0].message).toContain("turned away 1 waiting caller(s)");
            expect(stragglerWarnings[0].message).toContain("force-closed 0 in-use connection(s)");
        });
    });

    describe("shutdown — the shared, budget-aware grace window", () => {
        const TWO_ENTRY_CONFIG: DatabaseConfigShape = {
            default: "primary",
            bootCheck: "off",
            shutdownDrainGraceMs: 100,
            connections: {
                primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
                analytics: { driver: "postgres", host: "analytics.internal", database: "events", username: "reader" },
            },
        };

        test("pools drain CONCURRENTLY — two pools holding work share one grace window, not one each", async () => {
            const harness = buildManagerHarness(TWO_ENTRY_CONFIG, { executeLatencyMs: 400 });

            // One in-flight statement per entry: both connections are
            // still held when the drain begins, so both pools must sit
            // out the grace — the total tells sequential from shared.
            const primaryInFlight = harness.manager.connection().select("select long running");
            const analyticsInFlight = harness.manager.connection("analytics").select("select long running");
            await Bun.sleep(5);

            await harness.manager.shutdown();

            const report = harness.manager.shutdownReport();
            expect(report).toMatchObject({ drainedPoolCount: 2, forceClosedCount: 2 });
            // One shared 100ms window. The sequential shape this pins
            // against spent a full window PER pool (~200ms+).
            expect(report?.durationMs).toBeLessThan(170);

            await Promise.all([primaryInFlight, analyticsInFlight]);
        });

        test("the configured shutdownDrainGraceMs is the window the drain honours — and the straggler warning names it", async () => {
            const drainGraceConfig: DatabaseConfigShape = { ...SINGLE_ENTRY_CONFIG, shutdownDrainGraceMs: 80 };
            const harness = buildManagerHarness(drainGraceConfig, { executeLatencyMs: 400 });

            const inFlightSelect = harness.manager.connection().select("select long running");
            await Bun.sleep(5);

            await harness.manager.shutdown();

            expect(harness.manager.shutdownReport()).toMatchObject({ drainedPoolCount: 1, forceClosedCount: 1 });

            const stragglerWarnings = (await databaseRecords()).filter(
                (record) => record.level === LogLevel.WARN && record.message.includes("Draining the 'primary' (write) pool")
            );
            expect(stragglerWarnings).toHaveLength(1);
            expect(stragglerWarnings[0].message).toContain("still held after 80ms");

            await inFlightSelect;
        });

        test("the grace is clamped to the remaining shutdown budget, minus the margin — with a warning naming both numbers", async () => {
            const harness = buildManagerHarness(SINGLE_ENTRY_CONFIG, { executeLatencyMs: 400 });

            const inFlightSelect = harness.manager.connection().select("select long running");
            await Bun.sleep(5);

            // 1100ms of budget left, 1000ms margin → a 100ms effective
            // window. The default 5000ms grace would have let the
            // 400ms statement come home; the clamp force-closes it.
            const shutdownStartedAt = performance.now();
            await harness.manager.shutdown({ remainingMs: () => 1_100 - (performance.now() - shutdownStartedAt) });

            expect(harness.manager.shutdownReport()).toMatchObject({ forceClosedCount: 1 });
            expect(harness.manager.shutdownReport()?.durationMs).toBeLessThan(300);

            const clampWarnings = (await databaseRecords()).filter(
                (record) => record.level === LogLevel.WARN && record.message.includes("Database drain grace clamped")
            );
            expect(clampWarnings).toHaveLength(1);
            expect(clampWarnings[0].message).toContain("clamped from 5000ms");
            expect(clampWarnings[0].message).toContain("app.shutdown.timeoutMs");

            await inFlightSelect;
        });

        test("a budget below the margin floors the grace at zero — immediate force-close, never a negative wait", async () => {
            const harness = buildManagerHarness(SINGLE_ENTRY_CONFIG, { executeLatencyMs: 400 });

            const inFlightSelect = harness.manager.connection().select("select long running");
            await Bun.sleep(5);

            await harness.manager.shutdown({ remainingMs: () => 500 });

            expect(harness.manager.shutdownReport()).toMatchObject({ forceClosedCount: 1 });
            expect(harness.manager.shutdownReport()?.durationMs).toBeLessThan(150);

            await inFlightSelect;
        });

        test("a generous budget leaves the configured grace untouched — no clamp, no warning", async () => {
            const drainGraceConfig: DatabaseConfigShape = { ...SINGLE_ENTRY_CONFIG, shutdownDrainGraceMs: 200 };
            const harness = buildManagerHarness(drainGraceConfig, { executeLatencyMs: 30 });

            const inFlightSelect = harness.manager.connection().select("select briefly running");
            await Bun.sleep(5);

            await harness.manager.shutdown({ remainingMs: () => 30_000 });

            // The statement came home inside its untouched window.
            expect(harness.manager.shutdownReport()).toMatchObject({ forceClosedCount: 0 });

            const clampWarnings = (await databaseRecords()).filter(
                (record) => record.message.includes("Database drain grace clamped")
            );
            expect(clampWarnings).toEqual([]);

            await inFlightSelect;
        });
    });

    describe("the closed door after shutdown", () => {
        // Regression: connection() never read the shutdown flag, so a
        // first-ever request for a name after shutdown fell through the
        // cache miss, built fresh pools nothing would ever drain
        // (shutdown() is idempotent and had already run), and handed
        // back a working connection — while a name used BEFORE shutdown
        // failed loud at its drained pool. Same manager, same moment,
        // opposite behaviour.

        test("a connection used before shutdown is refused at the door afterwards", async () => {
            const harness = buildManagerHarness(SINGLE_ENTRY_CONFIG);
            await harness.manager.connection().select("select 1");

            await harness.manager.shutdown();

            expect(() => harness.manager.connection()).toThrow(DatabaseClosedError);
            expect(() => harness.manager.connection()).toThrow("the 'primary' connection can no longer be opened");
        });

        test("a name NEVER used before shutdown is refused identically — no fresh, never-drained pools on the way down", async () => {
            const harness = buildManagerHarness(TWO_ENTRY_CONFIG_WITHOUT_GRACE);
            await harness.manager.connection().select("select 1");

            await harness.manager.shutdown();
            const creationsAtShutdown = harness.writeConnections.length;

            expect(() => harness.manager.connection("analytics")).toThrow(DatabaseClosedError);
            expect(() => harness.manager.connection("analytics")).toThrow("'analytics'");
            // The door held: nothing was built for the late name.
            expect(harness.writeConnections.length).toBe(creationsAtShutdown);
        });

        test("an app with default: null keeps its persistent truth — DatabaseNotConfiguredError beats the closed door", async () => {
            const nullDefaultConfig: DatabaseConfigShape = {
                default: null,
                bootCheck: "off",
                connections: {},
            };
            const harness = buildManagerHarness(nullDefaultConfig);

            await harness.manager.shutdown();

            expect(() => harness.manager.connection()).toThrow(DatabaseNotConfiguredError);
        });

        test("shutdown stays idempotent with the guard in place", async () => {
            const harness = buildManagerHarness(SINGLE_ENTRY_CONFIG);
            await harness.manager.connection().select("select 1");

            await harness.manager.shutdown();
            const firstReport = harness.manager.shutdownReport();
            await harness.manager.shutdown();

            expect(harness.manager.shutdownReport()).toBe(firstReport);
        });
    });

    describe("boot-check report round-trip", () => {
        test("null until recorded, then the exact recorded report", () => {
            const { manager } = buildManagerHarness(SINGLE_ENTRY_CONFIG);

            expect(manager.bootCheckReport()).toBe(null);

            const report: BootCheckReport = { kind: "not-configured" };
            manager.recordBootCheckReport(report);

            expect(manager.bootCheckReport()).toBe(report);
        });
    });
});
