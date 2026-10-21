import { afterEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { StreamIdleTimeoutError } from "@voltis/modules/Database/Errors/StreamIdleTimeoutError";
import { archive, notes, teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped, flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { ResultStream } from "@voltis/modules/Database/Query/Execution/ResultStream";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

/**
 * A pooled stream, wired through a real manager. Its defining
 * property is that it decides LATE: `stream()` resolves nothing and
 * holds nothing, and the side, the connection and the cursor all
 * arrive at the FIRST PULL. That is what lets a write issued between
 * the two move the stream onto the primary, and it is why a stream
 * nobody iterates costs nothing at all.
 *
 * The other half is what happens when a stream ends badly. Release
 * judges the CONNECTION rather than the error: a query-class failure
 * closes the cursor and probes the connection before returning it, a
 * connection-class one skips the close entirely and hands back a
 * corpse to evict, and a request that settles with a stream still
 * open has its connection reclaimed by the leak net rather than
 * losing it for the process's lifetime.
 */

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

/** The streamed projection, scripted so a pull has rows to hold its connection with. */
const STREAM_TEXT_FRAGMENT = "\"archive\".\"id\" as \"c0\"";

/** The same projection over the table whose rows fail part way through. */
const FAILING_STREAM_TEXT_FRAGMENT = "\"notes\".\"body\" as \"c0\"";

type StreamHarness = {
    readonly connection: DatabaseConnection;
    readonly manager: DatabaseManager;
    readonly readConnections: FakeDriverConnection[];
    readonly writeConnections: FakeDriverConnection[];
    cursorsOpenedOn(side: "read" | "write"): number;
};

function buildHarness(overrides: Partial<DatabaseConfigShape> = {}): StreamHarness
{
    const readConnections: FakeDriverConnection[] = [];
    const writeConnections: FakeDriverConnection[] = [];

    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection, target) =>
        {
            fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 0, columnNames: [] });
            fakeConnection.scriptResultFor(STREAM_TEXT_FRAGMENT, {
                rows: [{ c0: 1 }, { c0: 2 }, { c0: 3 }],
                affectedCount: 3,
                columnNames: ["c0"],
            });
            // A row-level server failure part way through the set — the
            // shape only a cursor can meet, scripted on its own text so
            // the ordinary stream cases are untouched.
            fakeConnection.scriptCursorFailureAfterRowsFor(
                FAILING_STREAM_TEXT_FRAGMENT,
                { rows: [{ c0: 1 }, { c0: 2 }], affectedCount: 2, columnNames: ["c0"] },
                1,
                new QueryExecutionError("division by zero", { sqlState: "22012", sql: "select …", parameterCount: 0 })
            );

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

    const manager = new DatabaseManager({ ...SPLIT_ENTRY_CONFIG, ...overrides }, container, "fallback-app", driver, makePaginationSettings());

    return {
        connection: manager.connection(),
        manager,
        readConnections,
        writeConnections,
        cursorsOpenedOn: (side: "read" | "write"): number =>
        {
            const sideConnections = side === "read" ? readConnections : writeConnections;

            return sideConnections.reduce((total, fakeConnection) => total + fakeConnection.openedCursors.length, 0);
        },
    };
}

/** The stream every case here drives: one column, so the scripted rows and the projection agree. */
function streamOver(connection: DatabaseConnection, batchSize: number = 1): ResultStream<{ id: number }>
{
    return connection.from(archive).select(archive.id).stream({ batchSize });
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

    throw new Error("expected the pull to reject, but it resolved");
}

let restoreLogger: (() => void) | null = null;

function captureLogs(): CapturingTransport
{
    const installed = installCapturingLogger();

    restoreLogger = installed.restore;
    log().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);

    return installed.transport;
}

afterEach(() =>
{
    restoreLogger?.();
    restoreLogger = null;
});

describe("pooled streams through the wired connection", () => {
    describe("the side is decided at the first pull", () => {
        test("stream() itself acquires nothing and opens nothing", () => {
            const harness = buildHarness();

            streamOver(harness.connection);

            expect(harness.connection.stats().read?.size).toBe(0);
            expect(harness.connection.stats().write.size).toBe(0);
        });

        test("a frameless read-natured stream opens its cursor on the replica", async () => {
            const harness = buildHarness();
            const stream = streamOver(harness.connection);

            await stream.next();

            expect(harness.cursorsOpenedOn("read")).toBe(1);
            expect(harness.cursorsOpenedOn("write")).toBe(0);

            await stream.close();
        });

        test("a write issued BETWEEN stream() and the first pull moves that stream onto the primary", async () => {
            // The deferred decision is the whole point: the stream was
            // created before the invocation had written anything, and
            // read-your-writes still holds for it.
            const harness = buildHarness();

            await runInTestRequestScope(async () => {
                const stream = streamOver(harness.connection);

                await harness.connection.insert(teams).values({ name: "core" }).execute();
                await stream.next();

                expect(harness.cursorsOpenedOn("write")).toBe(1);
                expect(harness.cursorsOpenedOn("read")).toBe(0);

                await stream.close();
            });
        });

        test("a stream created AFTER the write opens on the primary too", async () => {
            const harness = buildHarness();

            await runInTestRequestScope(async () => {
                await harness.connection.insert(teams).values({ name: "core" }).execute();

                const stream = streamOver(harness.connection);

                await stream.next();

                expect(harness.cursorsOpenedOn("write")).toBe(1);

                await stream.close();
            });
        });

        test("a READ-pinned stream stays on the replica, write or no write", async () => {
            const harness = buildHarness();

            await runInTestRequestScope(async () => {
                await harness.connection.insert(teams).values({ name: "core" }).execute();

                const stream = harness.connection.read.from(archive).select(archive.id).stream({ batchSize: 1 });

                await stream.next();

                expect(harness.cursorsOpenedOn("read")).toBe(1);

                await stream.close();
            });
        });

        test("a stream whose with-clause writes opens on the primary by NATURE, with no sticky flag involved", async () => {
            const harness = buildHarness();
            const moved = harness.connection.insert(teams).values({ name: "core" }).returning().as("moved");
            const stream = harness.connection.with(moved).from(archive).select(archive.id).stream({ batchSize: 1 });

            await stream.next();

            expect(harness.cursorsOpenedOn("write")).toBe(1);
            expect(harness.cursorsOpenedOn("read")).toBe(0);

            await stream.close();
        });

        test("the cursor opens on the statement the builder compiled, annotated on its way out", async () => {
            const harness = buildHarness({ annotations: { enabled: true } });
            const stream = streamOver(harness.connection);

            await stream.next();

            const [cursor] = harness.readConnections[0].openedCursors;

            expect(cursor.statement.text).toContain("from \"archive\"");
            expect(cursor.statement.text).toContain("application='fallback-app'");
            expect(cursor.batchSize).toBe(1);

            await stream.close();
        });
    });

    describe("ending a stream returns its connection", () => {
        test.each([
            [
                "reading to exhaustion",
                async (connection: DatabaseConnection): Promise<void> =>
                {
                    for await (const row of streamOver(connection, 3))
                    {
                        expect(row).toBeDefined();
                    }
                },
            ],
            [
                "breaking out early",
                async (connection: DatabaseConnection): Promise<void> =>
                {
                    for await (const row of streamOver(connection, 1))
                    {
                        expect(row).toBeDefined();
                        break;
                    }
                },
            ],
            [
                "closing by hand",
                async (connection: DatabaseConnection): Promise<void> =>
                {
                    const stream = streamOver(connection, 1);

                    await stream.next();
                    await stream.close();
                },
            ],
        ])("%s hands the connection back idle, with nothing evicted", async (_label, consume) => {
            const harness = buildHarness();

            await consume(harness.connection);

            expect(harness.connection.stats().read).toMatchObject({ inUse: 0, idle: 1, evictedTotal: 0 });
        });
    });

    describe("a stream that ends badly", () => {
        test("a mid-stream QUERY failure closes the cursor, probes the connection and hands it back — the class says nothing about its health", async () => {
            const harness = buildHarness();
            const stream = harness.connection.from(notes).select(notes.body).stream({ batchSize: 1 });

            expect(await stream.next()).toMatchObject({ done: false });

            const rejection = await captureRejection(async () => await stream.next());

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("22012");

            const [connection] = harness.readConnections;

            expect(connection.openedCursors[0].isClosed).toBe(true);
            expect(connection.pingCount).toBe(1);
            expect(harness.connection.stats().read).toMatchObject({ inUse: 0, idle: 1, evictedTotal: 0 });
        });

        test("a connection LOST mid-stream is evicted with its cursor left alone — a close would wait on a backend that is gone", async () => {
            const harness = buildHarness();
            const stream = streamOver(harness.connection);

            await stream.next();

            const [connection] = harness.readConnections;

            connection.simulateDeath();

            expect(await captureRejection(async () => await stream.next())).toBeInstanceOf(ConnectionLostError);
            expect(connection.openedCursors[0].isClosed).toBe(false);
            expect(connection.pingCount).toBe(0);
            expect(harness.connection.stats().read).toMatchObject({ inUse: 0, size: 0, evictedTotal: 1 });
        });

        test("a request that settles with a stream still open has its connection reclaimed, and the leak is named", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            const store = new RequestScopedInstanceStore();

            await runInTestRequestScope(
                async () => {
                    const stream = streamOver(harness.connection);

                    await stream.next();

                    expect(harness.connection.stats().read?.inUse).toBe(1);
                },
                { store }
            );

            store.dispose({ outcome: "completed" });
            await flushTestLogger();

            // The sweep is fire-and-forget inside a synchronous
            // disposal, so the close settles on the microtask queue.
            await Promise.resolve();
            await Promise.resolve();

            expect(capturedLogs.records().some(
                (record) => record.message.startsWith("A stream on 'primary' was still open when its request settled")
            )).toBe(true);
            expect(harness.readConnections[0].openedCursors[0].isClosed).toBe(true);
            expect(harness.connection.stats().read).toMatchObject({ inUse: 0, idle: 1 });
        });

        test("a stream a command called in-process leaves open is closed when the command's scope ends, while its caller's runs on", async () => {
            captureLogs();
            const harness = buildHarness();
            const commandStore = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () => {
                // The command's frame names its caller's as its parent, as
                // the console kernel's does for an in-process call.
                await runInTestRequestScope(
                    async () => {
                        await streamOver(harness.connection).next();
                    },
                    { store: commandStore, parentFrame: RequestScope.currentFrame() }
                );

                commandStore.dispose({ outcome: "completed" });
                await Promise.resolve();
                await Promise.resolve();

                expect(harness.readConnections[0].openedCursors[0].isClosed).toBe(true);
                expect(harness.connection.stats().read).toMatchObject({ inUse: 0, idle: 1 });
                expect(RequestScope.hasActiveFrame()).toBe(true);
            });
        });
    });

    describe("the idle watchdog is configuration, end to end", () => {
        test("a configured window reclaims an abandoned stream, and the next pull names the window", async () => {
            // The watchdog's own warning is the stream suite's subject,
            // not this one's — captured so it stays out of the runner's
            // output.
            captureLogs();

            const harness = buildHarness({ streaming: { idleTimeoutMs: 30 } });
            const stream = streamOver(harness.connection);

            await stream.next();
            await Bun.sleep(80);

            const rejection = await captureRejection(async () => await stream.next());

            expect(rejection).toBeInstanceOf(StreamIdleTimeoutError);
            expect((rejection as Error).message).toContain("30ms");
            expect(harness.connection.stats().read).toMatchObject({ inUse: 0, idle: 1 });
        });

        test("a per-call null turns the watchdog OFF against a configured window", async () => {
            const harness = buildHarness({ streaming: { idleTimeoutMs: 30 } });
            const stream = harness.connection.from(archive).select(archive.id).stream({ batchSize: 1, idleTimeoutMs: null });

            await stream.next();
            await Bun.sleep(80);

            expect(await stream.next()).toMatchObject({ done: false });

            await stream.close();
        });
    });

    describe("shutdown", () => {
        test("a drain with no grace fails an open stream with ConnectionLostError rather than quietly ending it", async () => {
            // A stream that answered `done` on a drained pool would tell
            // its consumer the rows had run out, which is a lie.
            const harness = buildHarness({ shutdownDrainGraceMs: 0 });
            const stream = streamOver(harness.connection);

            await stream.next();
            await harness.manager.shutdown();

            expect(await captureRejection(async () => await stream.next())).toBeInstanceOf(ConnectionLostError);
        });
    });
});
