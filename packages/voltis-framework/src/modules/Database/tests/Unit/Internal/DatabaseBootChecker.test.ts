import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { DatabaseBootChecker } from "@voltis/modules/Database/Internal/DatabaseBootChecker";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import {
    CapturingTransport,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConfigShape, DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

const FULL_VERSION_BANNER = "PostgreSQL 18.6 (Ubuntu 18.6-1) on aarch64-unknown-linux-gnu";

const VALID_ENTRY: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "primary.internal",
    database: "app_db",
    username: "app_user",
};

let capturedLogs: { transport: CapturingTransport; restore: () => void };

beforeEach(() => {
    capturedLogs = installCapturingLogger();
});

afterEach(() => {
    capturedLogs.restore();
});

function versionAnsweringDriver(options: { encrypted?: boolean } = {}): FakeDriver
{
    return new FakeDriver({
        connectionOptions: { encrypted: options.encrypted ?? false },
        configureNewConnection: (connection) =>
        {
            connection.scriptResultFor("select version()", {
                rows: [{ version: FULL_VERSION_BANNER, version_num: "180006" }],
                affectedCount: 1,
            });
        },
    });
}

/** A server that answers the probe with the version the case is about. */
function driverReportingVersion(versionNum: string, banner: string = FULL_VERSION_BANNER): FakeDriver
{
    return new FakeDriver({
        configureNewConnection: (connection) =>
        {
            connection.scriptResultFor("select version()", {
                rows: [{ version: banner, version_num: versionNum }],
                affectedCount: 1,
            });
        },
    });
}

function buildChecker(
    databaseConfig: DatabaseConfigShape,
    driver: FakeDriver,
    isProductionEnvironment = false
): DatabaseBootChecker
{
    return new DatabaseBootChecker({
        databaseConfig,
        driver,
        fallbackApplicationName: "fallback-app",
        isProductionEnvironment,
    });
}

function singleEntryConfig(patch: Partial<DatabaseConfigShape> = {}): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "warn",
        connections: { primary: VALID_ENTRY },
        ...patch,
    };
}

async function databaseRecords(): Promise<readonly LogRecord[]>
{
    await flushTestLogger();

    return capturedLogs.transport.records().filter((record) => record.channel === "Database");
}

describe("DatabaseBootChecker", () => {
    describe("report kinds", () => {
        test("a null default with ZERO connections reports not-configured and pings nothing", async () => {
            const driver = versionAnsweringDriver();
            const checker = buildChecker({ default: null, bootCheck: "warn", connections: {} }, driver);

            const report = await checker.checkConfiguredConnections();

            expect(report).toEqual({ kind: "not-configured" });
            expect(driver.openedConnections).toHaveLength(0);

            const records = await databaseRecords();
            expect(records.some((record) => record.message.includes("No database configured"))).toBe(true);
        });

        test("a null default with connections still CHECKS them — not-configured needs both conditions", async () => {
            const driver = versionAnsweringDriver();
            const checker = buildChecker(
                { default: null, bootCheck: "warn", connections: { primary: VALID_ENTRY } },
                driver
            );

            const report = await checker.checkConfiguredConnections();

            expect(report.kind).toBe("checked");
        });

        test("bootCheck off reports check-off carrying the unchecked names, and opens no sockets", async () => {
            const driver = versionAnsweringDriver();
            const checker = buildChecker(
                {
                    default: "primary",
                    bootCheck: "off",
                    connections: { primary: VALID_ENTRY, reports: VALID_ENTRY },
                },
                driver
            );

            const report = await checker.checkConfiguredConnections();

            expect(report).toEqual({ kind: "check-off", connectionNames: ["primary", "reports"] });
            expect(driver.openedConnections).toHaveLength(0);

            const records = await databaseRecords();
            expect(records.some((record) => record.message.includes("unchecked connection(s): primary, reports")))
                .toBe(true);
        });

        test("a split entry is probed once per SIDE — write first, then read — with one outcome each", async () => {
            const driver = versionAnsweringDriver();
            const checker = buildChecker(
                singleEntryConfig({
                    connections: { primary: { ...VALID_ENTRY, read: { host: "replica.internal" } } },
                }),
                driver
            );

            const report = await checker.checkConfiguredConnections();

            expect(report.kind).toBe("checked");

            const outcomes = report.kind === "checked" ? report.outcomes : [];
            expect(outcomes.map((outcome) => [outcome.connectionName, outcome.side])).toEqual([
                ["primary", "write"],
                ["primary", "read"],
            ]);
            expect(driver.openedConnections).toHaveLength(2);
        });
    });

    describe("connected outcomes", () => {
        test("a reachable side reports its shortened version banner, encryption flag and duration — and closes its probe", async () => {
            const driver = versionAnsweringDriver({ encrypted: true });
            const checker = buildChecker(singleEntryConfig(), driver);

            const report = await checker.checkConfiguredConnections();
            const outcome = report.kind === "checked" ? report.outcomes[0] : null;

            expect(outcome).toMatchObject({
                connectionName: "primary",
                side: "write",
                status: "connected",
                serverVersion: "PostgreSQL 18.6",
                isEncrypted: true,
                failureDetail: null,
            });
            expect(outcome?.durationMs).toBeGreaterThanOrEqual(0);
            expect(driver.openedConnections[0].closeCount).toBe(1);
        });

        test("a version banner without two tokens survives unshortened, and a missing column reads unknown", async () => {
            const oddBannerDriver = new FakeDriver({
                configureNewConnection: (connection) =>
                {
                    connection.scriptResultFor("select version()", {
                        rows: [{ version: "weird", version_num: "180006" }],
                        affectedCount: 1,
                    });
                },
            });
            const missingColumnDriver = new FakeDriver();

            const oddReport = await buildChecker(singleEntryConfig(), oddBannerDriver).checkConfiguredConnections();
            const missingReport = await buildChecker(singleEntryConfig(), missingColumnDriver)
                .checkConfiguredConnections();

            expect(oddReport.kind === "checked" ? oddReport.outcomes[0].serverVersion : null).toBe("weird");
            expect(missingReport.kind === "checked" ? missingReport.outcomes[0].serverVersion : null)
                .toBe("unknown");

            // A probe with no version column has not proven the floor,
            // so the honest verdict is unsupported — reading it as
            // connected would let an unknown server through.
            expect(missingReport.kind === "checked" ? missingReport.outcomes[0].status : null).toBe("unsupported");
        });
    });

    describe("the PostgreSQL version floor", () => {
        test("the floor is stated once, as the server's own numeric version", () => {
            expect(DatabaseBootChecker.MINIMUM_SERVER_VERSION_NUM).toBe(180000);
        });

        test("a server below the floor is UNSUPPORTED, naming what it is and what is required", async () => {
            const report = await buildChecker(
                singleEntryConfig(),
                driverReportingVersion("170013", "PostgreSQL 17.13 (Ubuntu 17.13-1) on aarch64-unknown-linux-gnu")
            ).checkConfiguredConnections();
            const outcome = report.kind === "checked" ? report.outcomes[0] : null;

            expect(outcome).toMatchObject({ status: "unsupported", serverVersionNum: 170013 });
            expect(outcome?.failureDetail).toBe(
                "the server is PostgreSQL 17.13 (server_version_num 170013) — Voltis requires PostgreSQL 18 or later"
            );
        });

        test("an unsupported verdict is logged at ERROR — it is a compatibility failure, not a reachability warning", async () => {
            await buildChecker(singleEntryConfig(), driverReportingVersion("170013")).checkConfiguredConnections();

            const [unsupportedLine] = (await databaseRecords()).filter((record) => record.message.includes("is UNSUPPORTED"));

            expect(unsupportedLine.levelName).toBe("ERROR");
            expect(unsupportedLine.message).toContain("'primary' (write)");
        });

        test("the floor itself passes — the bound is inclusive", async () => {
            const report = await buildChecker(singleEntryConfig(), driverReportingVersion("180000")).checkConfiguredConnections();

            expect(report.kind === "checked" ? report.outcomes[0].status : null).toBe("connected");
        });

        test.each([
            ["a fractional number", "180000.5"],
            ["more digits than a version has", "1800001234"],
            ["a word", "eighteen"],
            ["an empty string", ""],
        ])("%s in server_version_num is not a version — the verdict is unsupported and the number stays null", async (_label, reported) => {
            // Never a guess: a version the checker cannot read is a
            // version it cannot vouch for.
            const report = await buildChecker(singleEntryConfig(), driverReportingVersion(reported))
                .checkConfiguredConnections();
            const outcome = report.kind === "checked" ? report.outcomes[0] : null;

            expect(outcome).toMatchObject({ status: "unsupported", serverVersionNum: null });
            expect(outcome?.failureDetail).toContain("reported no parseable server_version_num (banner:");
        });

        test("a bare major version is read as the number it is, and refused by the floor — never widened to meet it", async () => {
            const report = await buildChecker(singleEntryConfig(), driverReportingVersion("18")).checkConfiguredConnections();
            const outcome = report.kind === "checked" ? report.outcomes[0] : null;

            expect(outcome).toMatchObject({ status: "unsupported", serverVersionNum: 18 });
        });

        test("an unsupported probe still closes its connection — the verdict is about the server, not the socket", async () => {
            const driver = driverReportingVersion("170013");

            await buildChecker(singleEntryConfig(), driver).checkConfiguredConnections();

            expect(driver.openedConnections[0].closeCount).toBe(1);
        });
    });

    describe("unreachable outcomes", () => {
        test("a connect failure reports unreachable with the failure detail and a duration — and logs a warning", async () => {
            const driver = versionAnsweringDriver();
            driver.scriptConnectFailure(
                new ConnectionFailedError("postgres://app_user@primary.internal:5432/app_db", "connection refused")
            );
            const checker = buildChecker(singleEntryConfig(), driver);

            const report = await checker.checkConfiguredConnections();
            const outcome = report.kind === "checked" ? report.outcomes[0] : null;

            expect(outcome).toMatchObject({
                status: "unreachable",
                serverVersion: null,
                isEncrypted: null,
            });
            expect(outcome?.failureDetail).toContain("connection refused");
            expect(outcome?.durationMs).toBeGreaterThanOrEqual(0);

            const records = await databaseRecords();
            expect(records.some(
                (record) => record.level === LogLevel.WARN
                    && record.message.includes("'primary' (write) is unreachable")
            )).toBe(true);
        });

        test("a probe whose QUERY fails still closes its connection — the finally owns the teardown", async () => {
            const driver = new FakeDriver({
                configureNewConnection: (connection) =>
                {
                    connection.scriptFailureFor("select version()", new Error("permission denied"));
                },
            });
            const checker = buildChecker(singleEntryConfig(), driver);

            const report = await checker.checkConfiguredConnections();

            expect(report.kind === "checked" ? report.outcomes[0].status : null).toBe("unreachable");
            expect(driver.openedConnections[0].closeCount).toBe(1);
        });

        test("the checker NEVER throws under require — reachability policy belongs to the module, reporting belongs here", async () => {
            const driver = versionAnsweringDriver();
            driver.scriptConnectFailure(new ConnectionFailedError("postgres://x@y:1/z", "refused"));
            const checker = buildChecker(singleEntryConfig({ bootCheck: "require" }), driver);

            const report = await checker.checkConfiguredConnections();

            expect(report.kind).toBe("checked");
            expect(report.kind === "checked" ? report.outcomes[0].status : null).toBe("unreachable");
        });
    });

    describe("the probe timeout", () => {
        test("a connect that outlives bootCheckTimeoutMs reports unreachable naming the budget — and the LATE connection is closed when it finally lands", async () => {
            const driver = versionAnsweringDriver();
            driver.deferConnects();
            const checker = buildChecker(singleEntryConfig({ bootCheckTimeoutMs: 20 }), driver);

            const report = await checker.checkConfiguredConnections();
            const outcome = report.kind === "checked" ? report.outcomes[0] : null;

            expect(outcome?.status).toBe("unreachable");
            expect(outcome?.failureDetail).toContain("the boot check timed out after 20ms");
            expect(outcome?.durationMs).toBeGreaterThanOrEqual(15);

            // The race was lost, not abandoned: when the parked
            // connect finally settles, the probe's own flow runs to
            // its finally and closes the late connection — no leak.
            const lateConnection: FakeDriverConnection = driver.pendingConnects[0].resolveWithNewConnection();
            await Bun.sleep(0);

            expect(lateConnection.closeCount).toBe(1);
        });

        test("a late connect REJECTION after the timeout is fully handled — nothing floats", async () => {
            const driver = versionAnsweringDriver();
            driver.deferConnects();
            const checker = buildChecker(singleEntryConfig({ bootCheckTimeoutMs: 20 }), driver);

            const report = await checker.checkConfiguredConnections();
            expect(report.kind === "checked" ? report.outcomes[0].status : null).toBe("unreachable");

            driver.pendingConnects[0].rejectWith(new Error("arrived too late to matter"));
            await Bun.sleep(0);
        });
    });

    describe("the production plaintext flag", () => {
        test("in production, a connection that answered over plaintext logs the UNENCRYPTED warning", async () => {
            const checker = buildChecker(singleEntryConfig(), versionAnsweringDriver({ encrypted: false }), true);

            await checker.checkConfiguredConnections();

            const records = await databaseRecords();
            expect(records.some(
                (record) => record.level === LogLevel.WARN
                    && record.message.includes("'primary' (write) is UNENCRYPTED in production")
            )).toBe(true);
        });

        test("an encrypted production link, or a plaintext non-production one, raises no flag", async () => {
            await buildChecker(singleEntryConfig(), versionAnsweringDriver({ encrypted: true }), true)
                .checkConfiguredConnections();
            await buildChecker(singleEntryConfig(), versionAnsweringDriver({ encrypted: false }), false)
                .checkConfiguredConnections();

            const records = await databaseRecords();
            expect(records.some((record) => record.message.includes("UNENCRYPTED"))).toBe(false);
        });
    });
});
