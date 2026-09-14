import { afterEach, describe, expect, test } from "bun:test";

import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { TransactionStreamOpenError } from "@voltis/modules/Database/Errors/TransactionStreamOpenError";
import { archive, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

/**
 * Builders inside a transaction. The machinery is the raw verbs' own —
 * one session, one connection, one statement at a time — and what
 * these cases prove is that a builder is no exception to any of it:
 * its terminals join the ambient session rather than routing on their
 * own, and a locking select, refused outright outside a transaction,
 * is ordinary work inside one.
 *
 * The stream cases carry the sharpest rule. A transaction runs ONE
 * statement at a time, and a cursor is a statement that stays open,
 * so while a stream holds the session's slot every other statement is
 * REFUSED rather than queued behind an iteration that may never end —
 * turning what would be a self-deadlock into an error. Settlement
 * closes such a stream first, and the rows it had already fetched go
 * with it: a settled transaction must not go on handing out rows.
 */

// The runner and the settler narrate their lifecycle on the Database
// channel — a bound logger is a precondition for every case here.
ensureTestLoggerBootstrapped();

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

/** The stream's own projection, scripted so a pull has rows to hold the slot with. */
const STREAM_TEXT_FRAGMENT = "\"archive\".\"id\" as \"c0\"";

type TransactionHarness = {
    readonly connection: DatabaseConnection;
    readonly writeConnections: FakeDriverConnection[];
    readonly readConnections: FakeDriverConnection[];
    writeTexts(): readonly string[];
};

function buildHarness(): TransactionHarness
{
    const writeConnections: FakeDriverConnection[] = [];
    const readConnections: FakeDriverConnection[] = [];

    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection, target) =>
        {
            fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 0, columnNames: [] });
            fakeConnection.scriptResultFor(STREAM_TEXT_FRAGMENT, {
                rows: [{ c0: 1 }, { c0: 2 }, { c0: 3 }],
                affectedCount: 3,
                columnNames: ["c0"],
            });

            if (target.side === "read")
            {
                readConnections.push(fakeConnection);
            }
            else
            {
                writeConnections.push(fakeConnection);
            }
        },
    });

    const container = createTestServiceContainer();

    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    const manager = new DatabaseManager(SPLIT_ENTRY_CONFIG, container, "fallback-app", driver, makePaginationSettings());

    return {
        connection: manager.connection(),
        writeConnections,
        readConnections,
        writeTexts: (): readonly string[] =>
            writeConnections.flatMap((fakeConnection) => fakeConnection.executedStatements.map((statement) => statement.text)),
    };
}

async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to reject, but it resolved");
}

let restoreLogger: (() => void) | null = null;

function captureLogs(): CapturingTransport
{
    const installed = installCapturingLogger();

    restoreLogger = installed.restore;
    log().setLevel(LogLevel.DEBUG);

    return installed.transport;
}

afterEach(() =>
{
    restoreLogger?.();
    restoreLogger = null;
});

describe("query builders inside a transaction", () => {
    describe("the terminals join the session", () => {
        test("a builder read and a builder write run between begin and commit, on the ONE connection the transaction holds", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (): Promise<void> => {
                await harness.connection.from(users).get();
                await harness.connection.insert(teams).values({ name: "core" }).execute();
            });

            const texts = harness.writeTexts();

            expect(texts).toHaveLength(4);
            expect(texts[0]).toContain("begin");
            expect(texts[1]).toContain("from \"users\"");
            expect(texts[2]).toContain("insert into \"teams\"");
            expect(texts[3]).toContain("commit");

            // A read that would otherwise have gone to the replica ran
            // inside the transaction instead.
            expect(harness.readConnections).toHaveLength(0);
        });

        test("the handle's own builder verbs are the same machinery — they run on the same session", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (transaction): Promise<void> => {
                await transaction.from(users).get();
                await transaction.insert(teams).values({ name: "core" }).execute();
            });

            expect(harness.writeConnections).toHaveLength(1);
            expect(harness.writeTexts()).toHaveLength(4);
        });

        test("a READ-pinned builder read joins the transaction rather than escaping to a replica, and says so once", async () => {
            // Escaping would return data that ignores the transaction's
            // own writes. The override is announced, never refused:
            // read-pinned repository methods must stay composable.
            const capturedLogs = captureLogs();
            const harness = buildHarness();

            await harness.connection.transaction(async (): Promise<void> => {
                await harness.connection.read.from(users).get();
                await harness.connection.read.from(users).get();
            });

            await log().flush();

            const overrideReports = capturedLogs.records().filter(
                (record) => record.message.includes("-pinned statement inside the active transaction")
            );

            // Once at WARN, and every later override at debug: the
            // first one is news, a stream of them is noise.
            expect(overrideReports.filter((record) => record.levelName === "WARN")).toHaveLength(1);
            expect(overrideReports.filter((record) => record.levelName === "DEBUG")).toHaveLength(1);
            expect(harness.readConnections).toHaveLength(0);
        });

        test("a locking select is ordinary work inside a transaction — the refusal outside one is what the lock is for", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (): Promise<void> => {
                await harness.connection.from(users).lockForUpdate().get();
            });

            expect(harness.writeTexts()[1]).toContain("for update");
        });

        test("a manual handle's builders run on its session, and settle with it", async () => {
            const harness = buildHarness();
            const handle = await harness.connection.beginTransaction();

            await handle.from(users).get();
            await handle.insert(teams).values({ name: "core" }).execute();
            await handle.commit();

            expect(harness.writeTexts()).toHaveLength(4);
            expect(harness.writeTexts()[3]).toContain("commit");
        });
    });

    describe("a stream holds the session's one slot", () => {
        test("its cursor opens on the transaction's own connection, at the first pull", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (): Promise<void> => {
                const stream = harness.connection.from(archive).select(archive.id).stream({ batchSize: 1 });

                expect(harness.writeConnections[0].openedCursors).toHaveLength(0);

                await stream.next();

                expect(harness.writeConnections[0].openedCursors).toHaveLength(1);

                await stream.close();
            });
        });

        test("a stream nobody iterates claims nothing, so the transaction runs on undisturbed", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (): Promise<void> => {
                harness.connection.from(archive).select(archive.id).stream({ batchSize: 1 });

                await harness.connection.from(users).get();
            });

            expect(harness.writeConnections[0].openedCursors).toHaveLength(0);
            expect(harness.writeTexts()).toHaveLength(3);
        });

        test.each([
            ["a statement", async (connection: DatabaseConnection): Promise<unknown> => await connection.from(users).get()],
            ["a raw script", async (connection: DatabaseConnection): Promise<unknown> => await connection.unsafeRaw("select 1")],
            [
                "a second stream's first pull",
                async (connection: DatabaseConnection): Promise<unknown> =>
                    await connection.from(archive).select(archive.id).stream({ batchSize: 1 }).next(),
            ],
        ])("%s is REFUSED while the slot is held — a self-deadlock becomes an error", async (_label, attempt) => {
            const harness = buildHarness();

            await harness.connection.transaction(async (): Promise<void> => {
                const stream = harness.connection.from(archive).select(archive.id).stream({ batchSize: 1 });

                await stream.next();

                expect(await captureRejection(() => attempt(harness.connection))).toBeInstanceOf(TransactionStreamOpenError);

                await stream.close();
            });
        });

        test("closing the stream frees the slot, and the transaction carries on", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (): Promise<void> => {
                const stream = harness.connection.from(archive).select(archive.id).stream({ batchSize: 1 });

                await stream.next();
                await stream.close();
                await harness.connection.from(users).get();
            });

            // The cursor open is not an executed statement, so what
            // follows the stream in the log is the select itself.
            expect(harness.writeTexts()).toHaveLength(3);
            expect(harness.writeTexts()[1]).toContain("from \"users\"");
            expect(harness.writeTexts()[2]).toContain("commit");
        });

        test("settlement closes an open stream first, and the rows it had already fetched go with it", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            let abandoned: { next(): Promise<IteratorResult<unknown>> } | null = null;

            await harness.connection.transaction(async (): Promise<void> => {
                const stream = harness.connection.from(archive).select(archive.id).stream({ batchSize: 3 });

                await stream.next();
                abandoned = stream;
            });

            await log().flush();

            expect(harness.writeConnections[0].openedCursors[0].isClosed).toBe(true);
            expect(harness.writeTexts().at(-1)).toContain("commit");
            expect(capturedLogs.records().some(
                (record) => record.message.includes("still open when the transaction reached its own commit or rollback")
            )).toBe(true);

            // The remaining rows were buffered on the client, and a
            // settled transaction must not go on handing them out.
            const rejection = await captureRejection(async () => await (abandoned as unknown as { next(): Promise<unknown> }).next());

            expect(rejection).toBeInstanceOf(TransactionSettledError);
        });

        test("a savepoint scope closes the stream on its way out, so its control statements are never queued behind it", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness();

            await harness.connection.transaction(async (transaction): Promise<void> => {
                await transaction.savepoint(async (): Promise<void> => {
                    const stream = harness.connection.from(archive).select(archive.id).stream({ batchSize: 1 });

                    await stream.next();
                });

                await harness.connection.from(users).get();
            });

            await log().flush();

            expect(capturedLogs.records().some(
                (record) => record.message.includes("still open when the transaction reached a savepoint boundary")
            )).toBe(true);
            expect(harness.writeTexts().at(-1)).toContain("commit");
        });

        test("a stream created OUTSIDE the transaction stays pooled, even when it is pulled inside one", async () => {
            // The lease is chosen where the stream is created: a pooled
            // stream holds its own connection and has no business
            // claiming the transaction's slot.
            const harness = buildHarness();
            const stream = harness.connection.from(archive).select(archive.id).stream({ batchSize: 1 });

            await harness.connection.transaction(async (): Promise<void> => {
                await stream.next();

                // The slot is free, so ordinary work still runs.
                await harness.connection.from(users).get();
            });

            await stream.close();

            // Its side was resolved on its own terms — read-natured,
            // unpinned, frameless — so its cursor opened on the
            // replica while the transaction held the primary.
            expect(harness.readConnections[0].openedCursors).toHaveLength(1);
            expect(harness.writeConnections[0].openedCursors).toEqual([]);
        });
    });
});
