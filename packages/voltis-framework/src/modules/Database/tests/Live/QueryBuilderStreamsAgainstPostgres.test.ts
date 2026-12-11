import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { ConnectionAcquireTimeoutError } from "#voltis/modules/Database/Errors/ConnectionAcquireTimeoutError";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { StatementTimeoutError } from "#voltis/modules/Database/Errors/StatementTimeoutError";
import { StreamIdleTimeoutError } from "#voltis/modules/Database/Errors/StreamIdleTimeoutError";
import { UnrepresentableTemporalValueError } from "#voltis/modules/Database/Errors/UnrepresentableTemporalValueError";
import { backendStates, waitForValue, waitUntil, withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ensureTestLoggerBootstrapped, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import type { BackendState } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";

/**
 * Streams against a real server, where a cursor is not an abstraction
 * but a SUSPENDED PORTAL: a live thing on a backend, holding that
 * backend and a lock on the table it reads, between one pull and the
 * next.
 *
 * That is what makes these cases impossible to fake. A rival's `drop
 * table` blocks on the portal's own lock; a consumer that pauses too
 * long is cancelled by the server rather than by the client; a
 * terminated backend has to be released without a native close, which
 * would wait on a socket that is gone; and a row the client cannot
 * decode kills the connection mid-batch, which no scripted failure
 * reproduces.
 *
 * Every case ends with the pool's own counters, because the invariant
 * under all of it is that a stream never costs a connection: whatever
 * ends it, the connection is either back in the pool or accounted for
 * as evicted.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "qb_streams" });

const APPLICATION_NAME = "voltis-live-qb-streams";
const RIVAL_APPLICATION_NAME = "voltis-live-qb-streams-rival";

const events = table("voltis_live_qb_stream_events", {
    id: serial().primaryKey(),
    value: integer(),
});

/** Declared, never created: the shape a first pull meets when the table is not there. */
const absent = table("voltis_live_qb_stream_absent", {
    id: serial().primaryKey(),
});

const poisoned = table("voltis_live_qb_stream_poison", {
    id: serial().primaryKey(),
    happenedAt: timestamptz("happened_at"),
});

async function withConnection<ReturnType>(
    work: (connection: DatabaseConnection, manager: DatabaseManager) => Promise<ReturnType>,
    connectionOverrides: Record<string, unknown> = {}
): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: APPLICATION_NAME, withEncryption: false, connectionOverrides },
        work
    );
}

/** The suite's own backends, as the server currently sees them. */
async function ownBackends(): Promise<readonly BackendState[]>
{
    return await backendStates(harness, APPLICATION_NAME);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_qb_stream_events (
            id serial primary key,
            value integer not null
        );
        create table voltis_live_qb_stream_poison (
            id serial primary key,
            happened_at timestamptz not null
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`
        truncate voltis_live_qb_stream_events restart identity;
        truncate voltis_live_qb_stream_poison restart identity;
        insert into voltis_live_qb_stream_events (value)
            select generate_series(1, 20);
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_qb_stream_events;
            drop table if exists voltis_live_qb_stream_poison;
        `);
    }

    await harness.stop();
});

describe("streams against Postgres", () => {
    describe("a cursor is a live portal on a real backend", () => {
        liveTest("the backend is held between pulls, and returns to idle once the stream closes", async () => {
            await withConnection(async (connection) => {
                const stream = connection.from(events).select(events.id).stream({ batchSize: 2 });

                await stream.next();

                const [held] = await ownBackends();

                // A suspended portal is not an idle session: the server
                // still counts the statement as RUNNING, which is why
                // an abandoned stream is invisible to the idle-session
                // timeouts an operator might expect to catch it.
                expect(held.state).toBe("active");
                expect(held.query).toContain("voltis_live_qb_stream_events");

                await stream.close();
                await waitUntil(
                    async () => (await ownBackends()).every((backend) => backend.state === "idle"),
                    "the portal's backend has gone idle"
                );

                expect(connection.stats().write).toMatchObject({ inUse: 0, idle: 1 });
            });
        }, 15_000);

        liveTest("the portal's own lock blocks a rival's drop, and releases it the moment the stream closes", async () => {
            // The lock is the portal's, not the statement's: it is held
            // for as long as the consumer takes between pulls, which is
            // exactly why an abandoned stream is a production hazard.
            await withConnection(async (connection) => {
                const stream = connection.from(events).select(events.id).stream({ batchSize: 2 });

                await stream.next();

                const rival = await harness.openConnection({ applicationName: RIVAL_APPLICATION_NAME });

                try
                {
                    await rival.execute({ text: "set lock_timeout = '300ms'", parameters: [] });

                    const blocked = await FailureCapture.rejection(
                        () => rival.execute({ text: "drop table voltis_live_qb_stream_events", parameters: [] })
                    );

                    expect(blocked).toBeInstanceOf(QueryExecutionError);
                    expect((blocked as QueryExecutionError).sqlState).toBe("55P03");

                    await stream.close();

                    // With the portal gone the same drop succeeds, so
                    // the table is put straight back.
                    await rival.execute({ text: "drop table voltis_live_qb_stream_events", parameters: [] });
                    await rival.execute({
                        text: "create table voltis_live_qb_stream_events (id serial primary key, value integer not null)",
                        parameters: [],
                    });
                }
                finally
                {
                    await rival.close().catch(() => undefined);
                }
            });
        }, 15_000);
    });

    describe("the server's own limits reach the consumer", () => {
        liveTest("a consumer that pauses past statementTimeoutMs has its portal CANCELLED by the server", async () => {
            await withConnection(async (connection) => {
                await connection.transaction(async (transaction): Promise<void> => {
                    const stream = connection.from(events).select(events.id).stream({ batchSize: 1 });

                    await stream.next();
                    await Bun.sleep(700);

                    const rejection = await FailureCapture.rejection(async () => await stream.next());

                    expect(rejection).toBeInstanceOf(StatementTimeoutError);
                    await stream.close().catch(() => undefined);

                    // The transaction is aborted by the cancellation;
                    // letting it roll back is the honest ending.
                    expect(transaction.connectionName).toBe("primary");

                    throw rejection;
                }, { statementTimeoutMs: 300 }).catch(() => undefined);

                // The connection is back, and no backend is stuck
                // inside a transaction.
                await waitUntil(
                    async () => (await ownBackends()).every((backend) => backend.state === "idle"),
                    "no backend is left running a statement"
                );
                expect(connection.stats().write.inUse).toBe(0);
            });
        }, 20_000);

        liveTest("the same pause is fine when no statement timeout is set — a suspended portal is not a running statement", async () => {
            await withConnection(async (connection) => {
                const stream = connection.from(events).select(events.id).stream({ batchSize: 1 });

                await stream.next();
                await Bun.sleep(700);

                expect(await stream.next()).toMatchObject({ done: false });

                await stream.close();
            });
        }, 20_000);

        liveTest("an idle-in-transaction timeout never fires on a suspended portal — the server does not consider it idle", async () => {
            // The consequence of the state above: an operator relying
            // on idle_in_transaction_session_timeout to reclaim
            // abandoned work will never see it fire for a stream, which
            // is precisely why the module ships its own watchdog.
            await withConnection(async (connection) => {
                await connection.transaction(async (): Promise<void> => {
                    const stream = connection.from(events).select(events.id).stream({ batchSize: 1 });

                    await stream.next();
                    await Bun.sleep(600);

                    expect(await stream.next()).toMatchObject({ done: false });

                    await stream.close();
                }, { idleInTransactionTimeoutMs: 200 });
            });
        }, 20_000);

        liveTest("a row-level failure part way through the set reaches the pull, and the connection comes back", async () => {
            await withConnection(async (connection) => {
                const stream = connection
                    .from(events)
                    .select(events.id, events.value.dividedBy(events.value.minus(5)).as("ratio"))
                    .stream({ batchSize: 2 });

                const rejection = await FailureCapture.rejection(async () => {
                    for (let pull = 0; pull < 20; pull += 1)
                    {
                        const next = await stream.next();

                        if (next.done === true)
                        {
                            return "exhausted";
                        }
                    }

                    return "never failed";
                });

                expect(rejection).toBeInstanceOf(QueryExecutionError);
                expect((rejection as QueryExecutionError).sqlState).toBe("22012");
                expect(connection.stats().write).toMatchObject({ inUse: 0, idle: 1, evictedTotal: 0 });

                // The pool serves the next caller from the same
                // connection it just took back.
                expect(await connection.from(events).count()).toBe(20);
            });
        }, 15_000);

        liveTest("a statement the server refuses outright fails at the FIRST pull, not at stream()", async () => {
            // Opening a cursor sends nothing: the refusal can only
            // arrive once the portal is executed.
            await withConnection(async (connection) => {
                const stream = connection.from(absent).select(absent.id).stream({ batchSize: 2 });
                const rejection = await FailureCapture.rejection(async () => await stream.next());

                expect(rejection).toBeInstanceOf(QueryExecutionError);
                expect((rejection as QueryExecutionError).sqlState).toBe("42P01");
                expect(connection.stats().write).toMatchObject({ inUse: 0, idle: 1, evictedTotal: 0 });
            });
        }, 15_000);
    });

    describe("a connection that dies under an open cursor", () => {
        liveTest("the pull fails as a lost connection, the close settles at once, and the pool heals", async () => {
            await withConnection(async (connection) => {
                // One row per batch, so the next pull genuinely reaches
                // the socket rather than the rows already buffered.
                const stream = connection.from(events).select(events.id).stream({ batchSize: 1 });

                await stream.next();

                const backends = await ownBackends();

                expect(backends).toHaveLength(1);

                const [held] = backends;

                await harness.terminateBackend(held.pid);

                expect(await FailureCapture.rejection(async () => await stream.next())).toBeInstanceOf(ConnectionLostError);

                const closeStartedAt = performance.now();

                await stream.close();

                // A native close would have waited on a ready signal
                // the terminated backend can never send.
                expect(performance.now() - closeStartedAt).toBeLessThan(1_000);
                expect(connection.stats().write).toMatchObject({ inUse: 0, size: 0, evictedTotal: 1 });

                // The pool heals: the next statement opens a fresh
                // backend with a new pid. The terminated backend leaves
                // the server a moment after its socket closes, so the
                // listing is waited for until only the fresh one is left.
                expect(await connection.from(events).count()).toBe(20);

                const healedBackends = await waitForValue(
                    () => ownBackends(),
                    (backends) => backends.every((backend) => backend.pid !== held.pid),
                    "the terminated backend has left the server"
                );

                expect(healedBackends).toHaveLength(1);
            });
        }, 15_000);

        liveTest("a row the CLIENT cannot decode kills the connection mid-batch, and it is evicted rather than returned", async () => {
            // The third failure class, and the one only a cursor meets:
            // the parser throws while the native cursor decodes the row,
            // inside the socket's data listener, where the cursor
            // catches nothing and cannot carry on. The adapter ends the
            // connection with the parser's error; left to leave that
            // listener, the throw would be an uncaught exception, which
            // ends the process. A scripted failure cannot reproduce it,
            // and treating it as an ordinary query failure would return
            // a broken connection to the pool.
            await harness.adminExecute(
                "insert into voltis_live_qb_stream_poison (happened_at) values ('2026-01-01T00:00:00Z'), ('infinity')"
            );

            await withConnection(async (connection) => {
                const stream = connection.from(poisoned).select(poisoned.happenedAt).stream({ batchSize: 2 });
                const rejection = await FailureCapture.rejection(async () => await stream.next());

                expect(rejection).toBeInstanceOf(UnrepresentableTemporalValueError);
                expect(connection.stats().write).toMatchObject({ inUse: 0, size: 0, evictedTotal: 1 });

                await waitUntil(
                    async () => (await ownBackends()).every((backend) => backend.state === "idle"),
                    "no backend is left running a statement"
                );

                // The pool serves again from a fresh connection.
                expect(await connection.from(events).count()).toBe(20);
            });
        }, 15_000);

        liveTest("the same poison row read WITHOUT a cursor is an ordinary query failure the connection survives", async () => {
            await harness.adminExecute("insert into voltis_live_qb_stream_poison (happened_at) values ('infinity')");

            await withConnection(async (connection) => {
                const rejection = await FailureCapture.rejection(
                    () => connection.from(poisoned).select(poisoned.happenedAt).first()
                );

                expect(rejection).toBeInstanceOf(UnrepresentableTemporalValueError);

                // No cursor was involved, so the client never entered
                // the state that makes it unqueryable.
                expect(await connection.from(events).count()).toBe(20);
                expect(connection.stats().write.evictedTotal).toBe(0);
            });
        }, 15_000);
    });

    describe("what reclaims an abandoned stream", () => {
        liveTest("the idle watchdog closes the portal server-side, and the next pull names the window", async () => {
            const installed = installCapturingLogger();

            try
            {
                await withConnection(async (connection) => {
                    const stream = connection.from(events).select(events.id).stream({ batchSize: 1, idleTimeoutMs: 200 });

                    await stream.next();
                    await Bun.sleep(600);

                    const rejection = await FailureCapture.rejection(async () => await stream.next());

                    expect(rejection).toBeInstanceOf(StreamIdleTimeoutError);
                    expect((rejection as Error).message).toContain("200ms");

                    await waitUntil(
                        async () => (await ownBackends()).every((backend) => backend.state === "idle"),
                        "the abandoned portal's backend has gone idle"
                    );

                    expect(connection.stats().write).toMatchObject({ inUse: 0, idle: 1 });
                });
            }
            finally
            {
                installed.restore();
            }
        }, 20_000);

        liveTest("shutdown fails an open stream as a LOST connection rather than telling it the rows ran out", async () => {
            // `done` would say the set was fully read, which is a lie
            // the consumer cannot detect.
            await withConnection(
                async (connection, manager) => {
                    const stream = connection.from(events).select(events.id).stream({ batchSize: 1 });

                    await stream.next();
                    await manager.shutdown();

                    expect(await FailureCapture.rejection(async () => await stream.next())).toBeInstanceOf(ConnectionLostError);
                },
                { shutdownDrainGraceMs: 0 }
            );
        }, 15_000);
    });

    describe("a stream holds one connection, and the pool knows it", () => {
        liveTest("with a single-connection pool, a second stream's first pull times out, and closing the first frees it", async () => {
            await withConnection(
                async (connection) => {
                    const first = connection.from(events).select(events.id).stream({ batchSize: 1 });

                    await first.next();

                    const second = connection.from(events).select(events.id).stream({ batchSize: 1 });
                    const rejection = await FailureCapture.rejection(async () => await second.next());

                    expect(rejection).toBeInstanceOf(ConnectionAcquireTimeoutError);

                    await first.close();

                    const third = connection.from(events).select(events.id).stream({ batchSize: 1 });

                    expect(await third.next()).toMatchObject({ done: false });

                    await third.close();
                },
                { pool: { max: 1, acquireTimeoutMs: 300 } }
            );
        }, 15_000);
    });
});
