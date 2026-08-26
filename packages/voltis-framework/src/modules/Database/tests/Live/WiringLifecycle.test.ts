import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { AmbiguousColumnError } from "@voltis/modules/Database/Errors/AmbiguousColumnError";
import { Application } from "@voltis/modules/System/Application";
import { DB } from "@voltis/modules/Database/DB";
import { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { db } from "@voltis/modules/Database/Helpers/db";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * The whole boot-wired stack against real backends: a genuine
 * `Application.boot()` over a composed `live-app` fixture whose
 * `config/database.ts` targets voltis_test, then `db()` / `DB` /
 * container injection exercised through the module-registered manager
 * — the assembly no fake-driver tier can reach. Routing and sticky
 * behaviour are proven by asking the SERVER which pool ran each query
 * (each side carries its own `application_name`).
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-database-live-app-",
});

// Every application a test booted, so the afterEach can guarantee a
// settled shutdown (pools drained, signal state clean) even when a
// test fails midway.
const applicationsAwaitingTeardown = new Set<Application>();

const APPLICATION_NAME_SQL = "select current_setting('application_name') as executed_on";

function databaseConfigSource(databaseConfig: DatabaseConfigShape): string
{
    return "// Composed over `live-app` as `config/database.ts` (generated from the live harness coordinates).\n"
        + "import type { DatabaseConfigShape } from \"@voltis/modules/Database/Config/DatabaseConfig\";\n\n"
        + `export const databaseConfig: DatabaseConfigShape = ${JSON.stringify(databaseConfig, null, 4)};\n`;
}

function singleEntryConfig(options: {
    applicationName: string;
    bootCheck?: "off" | "warn";
    slowQueryMs?: number;
}): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: options.bootCheck ?? "off",
        ...(options.slowQueryMs === undefined ? {} : { logging: { slowQueryMs: options.slowQueryMs } }),
        connections: {
            primary: harness.connectionConfigEntry({ applicationName: options.applicationName }),
        },
    };
}

function splitEntryConfig(readApplicationName: string, writeApplicationName: string): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: {
                ...harness.connectionConfigEntry(),
                read: { applicationName: readApplicationName },
                write: { applicationName: writeApplicationName },
            },
        },
    };
}

async function bootComposedApplication(databaseConfig: DatabaseConfigShape): Promise<Application>
{
    const composedRoot = await composer.compose("live-app", {
        "config/database.ts": { inlineSource: databaseConfigSource(databaseConfig) },
    });

    const application = new Application({ basePath: composedRoot });
    applicationsAwaitingTeardown.add(application);

    // Phase 1 of the logger bootstrap is console-only; silence it so
    // each boot's pre-config narrative stays out of the runner output.
    // applyLoggerConfig() re-levels from the fixture's own config (the
    // null transport) as soon as configuration loads.
    getGlobalLogger().setLevel(LogLevel.SILENT);

    await application.boot();

    return application;
}

async function backendCountFor(applicationName: string): Promise<number>
{
    const result = await harness.adminExecute(
        "select count(*) as session_count from pg_stat_activity where application_name = $1",
        [applicationName]
    );

    return Number(result.rows[0]?.["session_count"]);
}

async function waitUntil(hasHappened: () => boolean | Promise<boolean>, description: string): Promise<void>
{
    const deadline = performance.now() + 3_000;

    while (performance.now() < deadline)
    {
        if (await hasHappened())
        {
            return;
        }

        await Bun.sleep(10);
    }

    throw new Error(`Timed out waiting until ${description}.`);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () => {
    await harness.stop();
});

describe("boot-wired database lifecycle against voltis_test", () => {
    beforeEach(() => {
        resetFrameworkGlobals();
    });

    // Hook registration order is teardown order: settle every booted
    // application FIRST (its pools hold sockets and its recorder holds
    // files inside the composed root), remove composed roots second,
    // and sweep the process globals last.
    afterEach(async () => {
        const pendingTeardowns = [...applicationsAwaitingTeardown].map(
            (application) => application.shutdown()
        );

        applicationsAwaitingTeardown.clear();

        // Deliberately not swallowed: a teardown that rejects means a
        // test left an application in a state it did not account for.
        await Promise.all(pendingTeardowns);
    });

    afterEach(async () => {
        await FixtureComposer.removeAll();
    });

    afterEach(() => {
        resetFrameworkGlobals();
    });

    describe("the boot check against the live server", () => {
        liveTest("a boot under bootCheck 'warn' reaches voltis_test and records a checked report carrying the server's own version", async () => {
            const application = await bootComposedApplication(
                singleEntryConfig({ applicationName: "voltis-live-wiring-boot", bootCheck: "warn" })
            );

            const manager = await application.container.resolve(DatabaseManager);
            const report = manager.bootCheckReport();

            expect(report?.kind).toBe("checked");

            const outcome = report?.kind === "checked" ? report.outcomes[0] : null;
            expect(outcome).toMatchObject({
                connectionName: "primary",
                side: "write",
                status: "connected",
                isEncrypted: false,
            });
            expect(outcome?.serverVersion ?? "").toMatch(/^PostgreSQL \d+/);
            expect(outcome?.durationMs).toBeGreaterThanOrEqual(0);
        });
    });

    describe("the boot-wired query surface", () => {
        liveTest("db() and DB round-trip real rows — DDL, insertReturning, selectOne, tagged sql and scalar over one live table", async () => {
            await bootComposedApplication(singleEntryConfig({ applicationName: "voltis-live-wiring-verbs" }));

            await DB.statement(
                "create table voltis_live_wiring (id bigint generated always as identity primary key, note text not null)"
            );

            const insertedRows = await db().insertReturning(
                "insert into voltis_live_wiring (note) values (:note)",
                { note: "wired 🙂" }
            );

            // int8 identity comes back as a STRING — the pinned type
            // map refuses to round bigints through IEEE 754 doubles.
            expect(insertedRows).toEqual([{ id: "1", note: "wired 🙂" }]);

            expect(await DB.selectOne("select note from voltis_live_wiring where id = :id", { id: 1 }))
                .toEqual({ note: "wired 🙂" });

            const taggedCount = await db().sql`
                select count(*)::int as total from voltis_live_wiring where note = ${"wired 🙂"}
            `.value();
            expect(taggedCount).toBe(1);

            expect(await db().scalar("select note from voltis_live_wiring order by id limit 1")).toBe("wired 🙂");
        });

        liveTest("a CTE-wrapped write returns its rows — the outer append applies even when the CTE body has its own returning", async () => {
            await bootComposedApplication(singleEntryConfig({ applicationName: "voltis-live-wiring-cte" }));

            await DB.statement("create table voltis_live_cte_source (id int primary key, note text not null)");
            await DB.statement("create table voltis_live_cte_target (id int primary key, note text not null)");
            await DB.insert(
                "insert into voltis_live_cte_source (id, note) values (:id, :note)",
                { id: 7, note: "movable" }
            );

            // The move-between-tables idiom: the CTE body deletes WITH
            // its own returning, and the appended outer returning is
            // what hands the inserted rows back to the caller.
            const movedRows = await db().insertReturning(
                "with moved as (delete from voltis_live_cte_source where id = :id returning *) "
                + "insert into voltis_live_cte_target select * from moved",
                { id: 7 }
            );

            expect(movedRows).toEqual([{ id: 7, note: "movable" }]);
            expect(await DB.scalar<number>("select count(*)::int from voltis_live_cte_source")).toBe(0);
            expect(await DB.selectOne("select * from voltis_live_cte_target")).toEqual({ id: 7, note: "movable" });
        });

        liveTest("the select-read-back CTE idiom executes and returns its rows — no returning is bolted onto the top-level select", async () => {
            // Regression: the sibling data-modifying-CTE idiom — the
            // one Postgres's own docs lead with. Its top-level command
            // is a select, which cannot carry returning: while the
            // append rule keyed on the token alone, this statement
            // reached the server as `… select * from ins\nreturning *`
            // and failed with 42601 instead of returning its rows.
            await bootComposedApplication(singleEntryConfig({ applicationName: "voltis-live-wiring-cte-readback" }));

            await DB.statement("create table voltis_live_cte_readback (id int primary key, note text not null)");

            const insertedRows = await db().insertReturning(
                "with ins as (insert into voltis_live_cte_readback (id, note) values (:id, :note) returning id) "
                + "select * from ins",
                { id: 1, note: "read back" }
            );
            const updateCount = await db().updateReturning<{ touched: string }>(
                "with u as (update voltis_live_cte_readback set note = 'touched' where id = :id returning *) "
                + "select count(*)::text as touched from u",
                { id: 1 }
            );

            expect(insertedRows).toEqual([{ id: 1 }]);
            expect(updateCount).toEqual([{ touched: "1" }]);
            expect(await DB.scalar<string>("select note from voltis_live_cte_readback where id = 1")).toBe("touched");
        });

        liveTest("a duplicated FIRST column is refused live — and row reads surface the documented last-occurrence collapse", async () => {
            await bootComposedApplication(singleEntryConfig({ applicationName: "voltis-live-wiring-ambiguous" }));

            const scalarRejection = await DB.scalar("select 1 as id, 2 as id").then(
                () => null,
                (reason: unknown) => reason
            );
            const valueRejection = await db().sql`select 1 as id, 2 as id`.value().then(
                () => null,
                (reason: unknown) => reason
            );

            expect(scalarRejection).toBeInstanceOf(AmbiguousColumnError);
            expect(valueRejection).toBeInstanceOf(AmbiguousColumnError);
            expect((scalarRejection as AmbiguousColumnError).columnName).toBe("id");

            // Only the FIRST name recurring trips the guard — a
            // unique first column answers exactly, duplicates or not
            // further right.
            expect(await DB.scalar("select 3 as note, 1 as id, 2 as id")).toBe(3);

            // Row reads keep the documented object-row collapse: one
            // `id` key per row, the LAST occurrence — pinned against
            // the real server because the docs state exactly this.
            expect(await DB.select("select 1 as id, 2 as id")).toEqual([{ id: 2 }]);
        });

        liveTest("the facade, the helper and container injection all surface the SAME manager and default connection", async () => {
            const application = await bootComposedApplication(
                singleEntryConfig({ applicationName: "voltis-live-wiring-identity" })
            );

            const resolvedManager = await application.container.resolve(DatabaseManager);
            const resolvedConnection = await application.container.resolve(DatabaseConnection);

            expect(DB.current()).toBe(resolvedManager);
            expect(db()).toBe(resolvedConnection);
            expect(DB.connection()).toBe(resolvedConnection);
            expect(resolvedManager.connection()).toBe(resolvedConnection);
        });
    });

    describe("split read/write pools over one server", () => {
        liveTest("verbs route by side and pins override — the server names the pool that ran each query", async () => {
            await bootComposedApplication(
                splitEntryConfig("voltis-live-routing-read", "voltis-live-routing-write")
            );

            // Frameless read verbs ride the read pool; pins override
            // the verb's nature in both directions.
            expect(await db().scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-routing-read");
            expect(await db().read.scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-routing-read");
            expect(await db().write.scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-routing-write");

            // A natural write names the write pool through its own
            // RETURNING clause.
            await DB.statement("create table voltis_live_routing (note text not null)");
            const writeRows = await db().insertReturning(
                "insert into voltis_live_routing (note) values (:note)\n"
                + "returning current_setting('application_name') as executed_on",
                { note: "routed" }
            );
            expect(writeRows).toEqual([{ executed_on: "voltis-live-routing-write" }]);

            // The tagged form always routes write — even with zero
            // interpolations, because templates are never parsed.
            const taggedRows = await db().sql`select current_setting('application_name') as executed_on`;
            expect(taggedRows).toEqual([{ executed_on: "voltis-live-routing-write" }]);
        });

        liveTest("sticky read-your-writes holds within one frame, resets for the next, and never applies framelessly", async () => {
            await bootComposedApplication(
                splitEntryConfig("voltis-live-sticky-read", "voltis-live-sticky-write")
            );

            await DB.statement("create table voltis_live_sticky (note text not null)");

            await runInTestRequestScope(async () => {
                // Before any write, this frame's reads ride the read pool.
                expect(await db().scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-sticky-read");

                await db().insert("insert into voltis_live_sticky (note) values (:note)", { note: "mine" });

                // After the write, the SAME frame's reads stay on the
                // write side — replication lag cannot lose this
                // caller's own write.
                expect(await db().scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-sticky-write");

                // An explicit pin still beats the sticky flag.
                expect(await db().read.scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-sticky-read");
            });

            // A NEW frame carries no memory of the previous caller's write.
            await runInTestRequestScope(async () => {
                expect(await db().scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-sticky-read");
            });

            // Framelessly, sticky is a designed no-op.
            expect(await db().scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-sticky-read");
        });
    });

    describe("observability through the booted logger", () => {
        liveTest("a slow live query logs exactly one redacted Database-channel warning", async () => {
            const sentinelValue = "LIVE-SENTINEL-SECRET-TOKEN";
            await bootComposedApplication(
                singleEntryConfig({ applicationName: "voltis-live-slow-query", slowQueryMs: 1 })
            );

            // The fixture's logging config uses the null transport;
            // swapping the BOOTED logger's transports for a capturing
            // one observes exactly what the configured stack would emit.
            const capturingTransport = new CapturingTransport();
            getGlobalLogger().setTransports([capturingTransport]);

            await db().select("select pg_sleep(0.05) as slept, :token as echoed", { token: sentinelValue });
            await getGlobalLogger().flush();

            const slowWarnings = capturingTransport.records().filter(
                (record) => record.channel === "Database"
                    && record.level === LogLevel.WARN
                    && record.message.includes("Slow query on 'primary' (write)")
            );

            expect(slowWarnings).toHaveLength(1);
            expect(slowWarnings[0].context["sql"]).toBe("select pg_sleep(0.05) as slept, $1 as echoed");
            expect(slowWarnings[0].context["parameterCount"]).toBe(1);
            expect(slowWarnings[0].message).not.toContain(sentinelValue);
            expect(JSON.stringify(slowWarnings[0].context)).not.toContain(sentinelValue);
        });
    });

    describe("shutdown", () => {
        liveTest("Application.shutdown() drains both sides' pools and the server sees every session go", async () => {
            const application = await bootComposedApplication(
                splitEntryConfig("voltis-live-drain-read", "voltis-live-drain-write")
            );

            // Warm one physical connection per side, then confirm the
            // server holds exactly those two sessions.
            expect(await db().scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-drain-read");
            expect(await db().write.scalar(APPLICATION_NAME_SQL)).toBe("voltis-live-drain-write");
            expect(await backendCountFor("voltis-live-drain-read")).toBe(1);
            expect(await backendCountFor("voltis-live-drain-write")).toBe(1);

            const manager = await application.container.resolve(DatabaseManager);
            await application.shutdown();

            expect(manager.shutdownReport()).toMatchObject({
                drainedPoolCount: 2,
                forceClosedCount: 0,
                rejectedWaiterCount: 0,
            });

            await waitUntil(
                async () => await backendCountFor("voltis-live-drain-read") === 0
                    && await backendCountFor("voltis-live-drain-write") === 0,
                "the server drops both drained pools' sessions"
            );
        });
    });
});
