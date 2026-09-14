import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { AmbiguousColumnError } from "@voltis/modules/Database/Errors/AmbiguousColumnError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { EmptyResultError } from "@voltis/modules/Database/Errors/EmptyResultError";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import {
    CapturingTransport,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

let capturedLogs: { transport: CapturingTransport; restore: () => void };

beforeEach(() => {
    capturedLogs = installCapturingLogger();
});

afterEach(() => {
    capturedLogs.restore();
});

type VerbHarness = {
    readonly connection: DatabaseConnection;
    readonly builtConnections: FakeDriverConnection[];
    readonly manager: DatabaseManager;
};

function buildVerbHarness(options: {
    slowQueryMs?: number | null;
    executeLatencyMs?: number;
    splitEntry?: boolean;
} = {}): VerbHarness
{
    const builtConnections: FakeDriverConnection[] = [];

    const driver = new FakeDriver({
        connectionOptions: { executeLatencyMs: options.executeLatencyMs ?? 0 },
        configureNewConnection: (fakeConnection) =>
        {
            builtConnections.push(fakeConnection);
        },
    });

    const databaseConfig: DatabaseConfigShape = {
        default: "primary",
        bootCheck: "off",
        ...(options.slowQueryMs === undefined ? {} : { logging: { slowQueryMs: options.slowQueryMs } }),
        connections: {
            primary: {
                driver: "postgres",
                host: "primary.internal",
                database: "app_db",
                username: "app_user",
                ...(options.splitEntry === true ? { read: { host: "replica.internal" } } : {}),
            },
        },
    };

    const container = createTestServiceContainer();
    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    const manager = new DatabaseManager(databaseConfig, container, "fallback-app", driver, makePaginationSettings());

    return { connection: manager.connection(), builtConnections, manager };
}

describe("DatabaseConnection verbs", () => {
    describe("write counts — the ?? 0 coalesce versus statement()'s honest null", () => {
        test("insert/update/delete coalesce an unreported count to 0, keep a genuine 0, and pass real counts through", async () => {
            const harness = buildVerbHarness();
            const firstConnection = () => harness.builtConnections[0];

            await harness.connection.select("warm the pool");
            firstConnection().scriptResultFor("count unreported", { rows: [], affectedCount: null });
            firstConnection().scriptResultFor("count zero", { rows: [], affectedCount: 0 });
            firstConnection().scriptResultFor("count three", { rows: [], affectedCount: 3 });

            expect(await harness.connection.insert("insert count unreported")).toBe(0);
            expect(await harness.connection.update("update count zero")).toBe(0);
            expect(await harness.connection.delete("delete count three")).toBe(3);
        });

        test("statement() reports number | null — absence never collapses to zero on the honest surface", async () => {
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptResultFor("count unreported", { rows: [], affectedCount: null });
            harness.builtConnections[0].scriptResultFor("count zero", { rows: [], affectedCount: 0 });

            expect(await harness.connection.statement("run count unreported")).toBe(null);
            expect(await harness.connection.statement("run count zero")).toBe(0);
        });
    });

    describe("single-value and single-row reads", () => {
        test("selectOne yields the first row, or null over nothing — never a throw", async () => {
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptResultFor("one row", {
                rows: [{ id: 1 }, { id: 2 }],
                affectedCount: 2,
            });

            expect(await harness.connection.selectOne("select one row")).toEqual({ id: 1 });
            expect(await harness.connection.selectOne("select nothing")).toBe(null);
        });

        test("scalar yields the first column of the first row — a genuinely NULL column stays null", async () => {
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptResultFor("a count", { rows: [{ total: "5", extra: 9 }], affectedCount: 1 });
            harness.builtConnections[0].scriptResultFor("a null cell", { rows: [{ note: null }], affectedCount: 1 });

            expect(await harness.connection.scalar("select a count")).toBe("5");
            expect(await harness.connection.scalar("select a null cell")).toBe(null);
        });

        test("scalar reads the statement's OWN first column — integer-like column names never reorder it", async () => {
            // Regression: Object.values enumerates integer-like keys
            // ascending, so `select "2024", "2023"` used to yield the
            // 2023 cell. The driver-reported columnNames carry the real
            // projection order.
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptResultFor("the year pivot", {
                rows: [{ "2024": 100, "2023": 90 }],
                affectedCount: 1,
                columnNames: ["2024", "2023"],
            });

            expect(await harness.connection.scalar("select the year pivot")).toBe(100);
        });

        test("scalar refuses a duplicated FIRST column with AmbiguousColumnError — while select over the same projection keeps the documented collapse", async () => {
            // `select a.id, b.id`: the row object holds one `id` key
            // (the last occurrence), so scalar's promised first cell
            // is unrecoverable — refusal, not the wrong answer. Row
            // reads stay unguarded by design: `select a.*, b.*` is
            // everyday join SQL, and the collapse there is the
            // documented alias-distinctly edge.
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptResultFor("the ambiguous single value", {
                rows: [{ id: 2 }],
                affectedCount: 1,
                columnNames: ["id", "id"],
            });
            harness.builtConnections[0].scriptResultFor("the ambiguous rows", {
                rows: [{ id: 2 }],
                affectedCount: 1,
                columnNames: ["id", "id"],
            });

            const rejection = await harness.connection.scalar("select the ambiguous single value").then(
                () => null,
                (reason: unknown) => reason
            );

            expect(rejection).toBeInstanceOf(AmbiguousColumnError);
            expect((rejection as AmbiguousColumnError).columnName).toBe("id");

            expect(await harness.connection.select("select the ambiguous rows")).toEqual([{ id: 2 }]);
        });

        test("scalar throws EmptyResultError over zero rows AND over a zero-column row", async () => {
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptResultFor("a zero-column row", { rows: [{}], affectedCount: 1 });

            await expect(harness.connection.scalar("select nothing")).rejects.toBeInstanceOf(EmptyResultError);
            await expect(harness.connection.scalar("select a zero-column row")).rejects.toBeInstanceOf(
                EmptyResultError
            );
        });
    });

    describe("the …Returning verbs' statement text", () => {
        test("a CTE-wrapped write still gains the outer '\\nreturning *' — the CTE body's own returning does not count", async () => {
            // Regression: a returning token anywhere once suppressed
            // the append, so this shape silently produced zero rows.
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            await harness.connection.insertReturning(
                "with moved as (delete from old_rows returning *) insert into t select * from moved"
            );

            const lastExecutedText = harness.builtConnections[0].executedStatements.at(-1)?.text;

            expect(lastExecutedText).toBe(
                "with moved as (delete from old_rows returning *) insert into t select * from moved\nreturning *"
            );
        });

        test("a plain statement gains exactly '\\nreturning *'; a caller clause is respected; one trailing semicolon is stripped", async () => {
            const harness = buildVerbHarness();

            await harness.connection.insertReturning("insert into t (a) values (:a)", { a: 1 });
            await harness.connection.updateReturning("update t set a = 2 returning id");
            await harness.connection.deleteReturning("delete from t where a = 3;");

            const writtenTexts = harness.builtConnections[0].executedStatements.map((statement) => statement.text);

            expect(writtenTexts).toEqual([
                "insert into t (a) values ($1)\nreturning *",
                "update t set a = 2 returning id",
                "delete from t where a = 3\nreturning *",
            ]);
        });

        test("the returning rows come back as the verb's result", async () => {
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptResultFor("insert into users", {
                rows: [{ id: 7, name: "Ada" }],
                affectedCount: 1,
            });

            expect(await harness.connection.insertReturning("insert into users (name) values (:name)", { name: "Ada" }))
                .toEqual([{ id: 7, name: "Ada" }]);
        });

        test("the select-read-back CTE idiom passes through untouched and its rows come back — no returning is bolted onto a select", async () => {
            // Regression: the depth-aware token check alone appended
            // `returning *` to this idiom's top-level select — a
            // clause select cannot carry. The command rule leaves the
            // statement exactly as written.
            const readBackSql = "with ins as (insert into users (name) values ('Ada') returning id) select * from ins";
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptResultFor("with ins as", { rows: [{ id: 7 }], affectedCount: 1 });

            const returnedRows = await harness.connection.insertReturning(readBackSql);

            expect(harness.builtConnections[0].executedStatements.at(-1)?.text).toBe(readBackSql);
            expect(returnedRows).toEqual([{ id: 7 }]);
        });
    });

    describe("release discipline", () => {
        test("a failing execute still releases the connection — nothing stays checked out after a rejection", async () => {
            const queryFailure = new QueryExecutionError("boom", { sqlState: null, sql: "x", parameterCount: 0 });
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptFailureFor("explode", queryFailure);

            await expect(harness.connection.select("select explode")).rejects.toBe(queryFailure);

            expect(harness.connection.stats().write.inUse).toBe(0);

            // A QUERY-class failure leaves the physical connection
            // healthy — the next verb reuses it rather than evicting.
            await harness.connection.select("select after failure");
            expect(harness.connection.stats().write).toMatchObject({ createdTotal: 1, evictedTotal: 0 });
        });

        test("a ConnectionLostError marks the wrapper dead so release evicts and the next verb gets a fresh connection", async () => {
            const harness = buildVerbHarness();

            await harness.connection.select("warm the pool");
            harness.builtConnections[0].scriptFailureFor(
                "explode",
                new ConnectionLostError("postgres://fake", "the backend vanished mid-query")
            );

            await expect(harness.connection.select("select explode")).rejects.toBeInstanceOf(ConnectionLostError);

            await harness.connection.select("select after the loss");

            expect(harness.builtConnections).toHaveLength(2);
            expect(harness.builtConnections[0].closeCount).toBe(1);
            expect(harness.connection.stats().write).toMatchObject({ createdTotal: 2, evictedTotal: 1 });
        });
    });

    describe("slow-query reporting", () => {
        test("a statement over the threshold logs exactly one Database-channel warning — sql text and parameter COUNT, never the value", async () => {
            const sentinelValue = "SENTINEL-PARAMETER-SECRET";
            const harness = buildVerbHarness({ slowQueryMs: 1, executeLatencyMs: 8 });

            await harness.connection.select("select slowly where token = $1", [sentinelValue]);
            await flushTestLogger();

            const slowWarnings = capturedLogs.transport.records().filter(
                (record) => record.channel === "Database"
                    && record.level === LogLevel.WARN
                    && record.message.includes("Slow query on 'primary' (write)")
            );

            expect(slowWarnings).toHaveLength(1);
            expect(slowWarnings[0].message).toContain("(threshold 1ms)");
            expect(slowWarnings[0].context["sql"]).toBe("select slowly where token = $1");
            expect(slowWarnings[0].context["parameterCount"]).toBe(1);
            // Redaction sweep over everything the record carries as
            // data — message and context; the value must be nowhere.
            expect(slowWarnings[0].message).not.toContain(sentinelValue);
            expect(JSON.stringify(slowWarnings[0].context)).not.toContain(sentinelValue);
        });

        test("a slow unsafeRaw withholds its statement text — the one path where the text itself carries the values", async () => {
            // Every other verb binds its values, so logging its text is
            // safe. unsafeRaw splices values INTO the text, so the
            // whole text is withheld from the slow-query warning.
            const splicedSentinel = "SENTINEL-SPLICED-SECRET";
            const harness = buildVerbHarness({ slowQueryMs: 1, executeLatencyMs: 8 });

            await harness.connection.unsafeRaw(`insert into audit (token) values ('${splicedSentinel}')`);
            await flushTestLogger();

            const slowWarnings = capturedLogs.transport.records().filter(
                (record) => record.channel === "Database"
                    && record.level === LogLevel.WARN
                    && record.message.includes("Slow query on 'primary' (write)")
            );

            expect(slowWarnings).toHaveLength(1);
            expect(slowWarnings[0].message).toContain("(threshold 1ms)");
            expect(slowWarnings[0].context["sql"]).toBe("[unsafeRaw statement — text withheld from logs]");
            expect(slowWarnings[0].context["parameterCount"]).toBe(0);
            expect(slowWarnings[0].message).not.toContain(splicedSentinel);
            expect(JSON.stringify(slowWarnings[0].context)).not.toContain(splicedSentinel);
        });

        test("under the threshold, and with no threshold configured, nothing is logged", async () => {
            const underThresholdHarness = buildVerbHarness({ slowQueryMs: 10_000 });
            await underThresholdHarness.connection.select("select fast");

            const unconfiguredHarness = buildVerbHarness({ executeLatencyMs: 8 });
            await unconfiguredHarness.connection.select("select slowly");

            await flushTestLogger();
            const slowWarnings = capturedLogs.transport.records().filter(
                (record) => record.message.includes("Slow query")
            );

            expect(slowWarnings).toEqual([]);
        });
    });

    describe("stats()", () => {
        test("a split entry reports both sides; a single-pool entry reports read: null", async () => {
            const splitHarness = buildVerbHarness({ splitEntry: true });
            await splitHarness.connection.select("warm the read side");
            await splitHarness.connection.insert("warm the write side");

            const splitStats = splitHarness.connection.stats();
            expect(splitStats.write).toMatchObject({ size: 1, createdTotal: 1 });
            expect(splitStats.read).toMatchObject({ size: 1, createdTotal: 1 });

            const singleHarness = buildVerbHarness();
            expect(singleHarness.connection.stats().read).toBe(null);
        });
    });
});
