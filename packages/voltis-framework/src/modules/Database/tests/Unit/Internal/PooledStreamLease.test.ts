import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ColumnCipher } from "@voltis/modules/Database/Query/Execution/ColumnCipher";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { PooledStreamLease } from "@voltis/modules/Database/Internal/PooledStreamLease";
import { ProgrammedConnectionFactory } from "@voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { StatementAnnotator } from "@voltis/modules/Database/Query/Execution/StatementAnnotator";
import { StreamReleaseOutcome } from "@voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { OpenStream } from "@voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { ResolvedPoolConfig } from "@voltis/modules/Database/Types/ResolvedPoolConfig";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

/**
 * `acquire()` is all-or-nothing. Everything after the pooled
 * connection is checked out — the cursor open AND arming the
 * request-settlement leak net — has to unwind through the lease's own
 * release, or the connection is lost for the process's lifetime: it
 * stays in `inUseConnections` with a live cursor on it, so the pool's
 * `max` drops by one with no healing path, and repeating it `max`
 * times kills that side of the pool entirely.
 *
 * Arming can genuinely fail: it resolves `DatabaseRequestState`
 * through the active frame's instance store, and a request settling
 * during that await disposes the store — precisely the race the leak
 * net exists for. These cases drive that failure through a REAL pool
 * and a REAL router, so what they assert is the pool's own counters,
 * not a mock's call log.
 */

const STATEMENT: CompiledStatement = { text: "select id from users", parameters: [] };

const BASE_POOL_CONFIG: ResolvedPoolConfig = {
    min: 0,
    max: 1,
    // Short on purpose: if a leaked connection ever strands the pool
    // again, the follow-up acquire fails fast instead of hanging the
    // suite until a default-length window expires.
    acquireTimeoutMs: 250,
    idleTimeoutSeconds: 60,
    maxLifetimeSeconds: 1_800,
    validatePingAfterIdleSeconds: 60,
    resetSessionOnRelease: "off",
};

const openPools: ConnectionPool[] = [];

let capturedLogs: CapturingTransport;
let restoreLogger: () => void = (): void => undefined;

beforeEach(() => {
    const installed = installCapturingLogger();

    capturedLogs = installed.transport;
    restoreLogger = installed.restore;
});

afterEach(() => {
    restoreLogger();
});

afterEach(async () => {
    // A pool owns an unref'd reaper interval; draining it is this
    // suite's own cleanup duty, not the runner's.
    for (const pool of openPools.splice(0))
    {
        await pool.drain(0);
    }
});

function buildPool(factory: ProgrammedConnectionFactory, overrides: Partial<ResolvedPoolConfig> = {}): ConnectionPool
{
    const pool = new ConnectionPool(
        "primary",
        ConnectionSide.Write,
        { ...BASE_POOL_CONFIG, ...overrides },
        factory.factory,
        (): void => undefined
    );

    openPools.push(pool);

    return pool;
}

/** A container whose request-scoped `DatabaseRequestState` cannot be resolved — the arming failure, at its real source. */
function containerWithUnresolvableRequestState(failure: Error): ServiceContainer
{
    const container = createTestServiceContainer();

    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        (): DatabaseRequestState => { throw failure; },
        "DatabaseRequestState"
    );

    return container;
}

/**
 * The request state, recording what the leak net was asked to hold —
 * registration is otherwise invisible until a request settles, which
 * is the registry's own suite's subject rather than the lease's.
 */
class RecordingRequestState extends DatabaseRequestState
{
    public readonly registeredStreams: OpenStream[] = [];
    public readonly clearedStreams: OpenStream[] = [];

    public override registerOpenStream(stream: OpenStream, store: RequestScopedInstanceStore): void
    {
        this.registeredStreams.push(stream);
        super.registerOpenStream(stream, store);
    }

    public override clearClosedStream(stream: OpenStream): void
    {
        this.clearedStreams.push(stream);
        super.clearClosedStream(stream);
    }
}

/** The same registration the framework module makes, over the state the test holds. */
function containerWithGivenRequestState(state: DatabaseRequestState): ServiceContainer
{
    const container = createTestServiceContainer();

    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => state,
        "DatabaseRequestState"
    );

    return container;
}

/** The same registration the framework module makes — arming succeeds. */
function containerWithRequestState(): ServiceContainer
{
    return containerWithGivenRequestState(new DatabaseRequestState());
}

function buildLease(pool: ConnectionPool, container: ServiceContainer, statement: CompiledStatement = STATEMENT): PooledStreamLease
{
    return new PooledStreamLease({
        connectionName: "primary",
        statement,
        batchSize: 100,
        // No read side and no sticky: side resolution touches no
        // request state, so the ONLY thing that can fail in these
        // cases is the arming under test.
        router: new ReadWriteRouter("primary", false, false, container),
        naturalSide: ConnectionSide.Read,
        pinnedSide: null,
        poolForSide: (): ConnectionPool => pool,
        annotator: StatementAnnotator.disabled(),
        cipher: new ColumnCipher(container),
    });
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

type SplitLeaseOptions = {
    readonly naturalSide: ConnectionSide;
    readonly pinnedSide?: ConnectionSide | null;
    readonly sticky?: boolean;
    readonly container?: ServiceContainer;
};

/** A lease over a connection that HAS a read side, so side resolution is a real decision. */
function buildSplitLease(options: SplitLeaseOptions): {
    readonly lease: PooledStreamLease;
    readonly readPool: ConnectionPool;
    readonly writePool: ConnectionPool;
}
{
    const container = options.container ?? containerWithRequestState();
    const readPool = buildPool(new ProgrammedConnectionFactory());
    const writePool = buildPool(new ProgrammedConnectionFactory());
    const lease = new PooledStreamLease({
        connectionName: "primary",
        statement: STATEMENT,
        batchSize: 100,
        router: new ReadWriteRouter("primary", true, options.sticky ?? false, container),
        naturalSide: options.naturalSide,
        pinnedSide: options.pinnedSide ?? null,
        poolForSide: (side: ConnectionSide): ConnectionPool => (side === ConnectionSide.Read ? readPool : writePool),
        annotator: StatementAnnotator.disabled(),
        cipher: new ColumnCipher(container),
    });

    return { lease, readPool, writePool };
}

function streamStub(): OpenStream
{
    return {
        connectionName: "primary",
        isOpen: true,
        statementDescription: { sql: STATEMENT.text, parameterCount: 0 },
        close: async (): Promise<void> => undefined,
        dropFetchedRows: (): void => undefined,
    };
}

describe("PooledStreamLease", () => {
    describe("acquire() unwinds completely when arming the leak net fails", () => {
        test("the pooled connection goes back to the pool rather than staying checked out forever", async () => {
            const armingFailure = new Error("the request-scoped store was disposed mid-resolve");
            const container = containerWithUnresolvableRequestState(armingFailure);
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, container);

            await runInTestRequestScope(async () => {
                await expect(lease.acquire(streamStub())).rejects.toThrow(
                    "the request-scoped store was disposed mid-resolve"
                );
            });

            const stats = pool.stats();

            expect(stats.inUse).toBe(0);
            expect(stats.idle).toBe(1);
            expect(stats.size).toBe(1);
        });

        test("the cursor opened before the failure is closed, so no portal is left on the returned connection", async () => {
            const container = containerWithUnresolvableRequestState(new Error("arming failed"));
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, container);

            await runInTestRequestScope(async () => {
                await expect(lease.acquire(streamStub())).rejects.toThrow("arming failed");
            });

            const [connection] = factory.builtConnections;
            const [cursor] = connection.openedCursors;

            expect(cursor).toBeDefined();
            expect(cursor.isClosed).toBe(true);
        });

        test("the caller is told why the ACQUIRE failed — the arming failure, never a cleanup failure that replaced it", async () => {
            const armingFailure = new Error("arming is the failure the caller must see");
            const container = containerWithUnresolvableRequestState(armingFailure);
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, container);

            await runInTestRequestScope(async () => {
                // Identity, not just a message match: the release path
                // runs its own close and ping, and either could throw
                // something that masks the real cause.
                const rejection = await lease.acquire(streamStub()).then(
                    (): unknown => null,
                    (failure: unknown): unknown => failure
                );

                expect(rejection).toBe(armingFailure);
            });
        });

        test("the pool is not permanently shrunk: a later stream still acquires on a max-1 pool", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory, { max: 1 });
            const failingLease = buildLease(pool, containerWithUnresolvableRequestState(new Error("arming failed")));

            await runInTestRequestScope(async () => {
                await expect(failingLease.acquire(streamStub())).rejects.toThrow("arming failed");
            });

            // The regression this guards: with the connection stranded,
            // the pool's one slot is gone and this acquire times out
            // instead of being served.
            const workingLease = buildLease(pool, containerWithRequestState());
            const cursor = await runInTestRequestScope(async () => await workingLease.acquire(streamStub()));

            expect(cursor).toBeDefined();
            expect(pool.stats().inUse).toBe(1);

            await workingLease.release(StreamReleaseOutcome.Returned, null);
        });
    });

    describe("acquire() unwinds completely when the cursor open fails", () => {
        test("a connection lost at the open is evicted rather than returned, and no cursor is closed", async () => {
            // The realistic open-time failure. Opening a cursor only
            // constructs it and submits it, so a statement the SERVER
            // refuses surfaces from the first read instead; what can
            // fail at the open itself is the connection under it.
            const factory = new ProgrammedConnectionFactory({}, (connection) => connection.simulateDeath());
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            const rejection = await runInTestRequestScope(
                async () => await captureRejection(() => lease.acquire(streamStub()))
            );

            expect(rejection).toBeInstanceOf(ConnectionLostError);

            const stats = pool.stats();

            expect(stats.evictedTotal).toBe(1);
            expect(stats.size).toBe(0);
            expect(stats.inUse).toBe(0);

            // Nothing is closed: a close on a lost connection would wait
            // on a socket that is gone, and the cursor never reached the
            // lease to be closed in the first place.
            const [connection] = factory.builtConnections;

            expect(connection.openedCursors[0].isClosed).toBe(false);
        });

        test("a query-class failure surfaces from the FIRST READ, and the connection it never harmed goes back usable", async () => {
            // Stacked text is the shape: the server answers 42601, but
            // only once the portal is executed. The acquire therefore
            // SUCCEEDS, and the failure the caller must handle belongs
            // to the read.
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState(), { text: "select 1; select 2", parameters: [] });

            const cursor = await runInTestRequestScope(async () => await lease.acquire(streamStub()));

            expect(pool.stats().inUse).toBe(1);

            const readFailure = await captureRejection(() => cursor.read());

            expect(readFailure).toBeInstanceOf(QueryExecutionError);
            expect((readFailure as QueryExecutionError).sqlState).toBe("42601");

            // The failure said nothing about the connection's health, so
            // the lease's usability probe passes and the connection is
            // returned rather than evicted.
            await lease.release(StreamReleaseOutcome.Failed, readFailure);

            const stats = pool.stats();

            expect(stats.inUse).toBe(0);
            expect(stats.idle).toBe(1);
            expect(stats.evictedTotal).toBe(0);
        });
    });

    describe("a successful acquire is unaffected", () => {
        test("the cursor is handed back open, the connection is in use, and release returns it", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            const cursor = await runInTestRequestScope(async () => await lease.acquire(streamStub()));

            expect(pool.stats().inUse).toBe(1);

            const [connection] = factory.builtConnections;
            const [openedCursor] = connection.openedCursors;

            expect(openedCursor.isClosed).toBe(false);
            expect(cursor).toBe(openedCursor);

            await lease.release(StreamReleaseOutcome.Returned, null);

            expect(pool.stats().inUse).toBe(0);
            expect(pool.stats().idle).toBe(1);
            expect(openedCursor.isClosed).toBe(true);
        });
    });

    describe("the side is resolved at the acquire, from the nature the builder declared", () => {
        test("a read-natured stream on a split connection acquires on the READ side", async () => {
            const split = buildSplitLease({ naturalSide: ConnectionSide.Read });

            await runInTestRequestScope(async () => await split.lease.acquire(streamStub()));

            expect(split.readPool.stats().inUse).toBe(1);
            expect(split.writePool.stats().size).toBe(0);
        });

        test("a WRITE-natured statement — a select whose with clause writes — acquires on the write side", async () => {
            const split = buildSplitLease({ naturalSide: ConnectionSide.Write });

            await runInTestRequestScope(async () => await split.lease.acquire(streamStub()));

            expect(split.writePool.stats().inUse).toBe(1);
            expect(split.readPool.stats().size).toBe(0);
        });

        test("a stream pinned to the write side acquires there even though it only reads", async () => {
            const split = buildSplitLease({ naturalSide: ConnectionSide.Read, pinnedSide: ConnectionSide.Write });

            await runInTestRequestScope(async () => await split.lease.acquire(streamStub()));

            expect(split.writePool.stats().inUse).toBe(1);
        });

        test("a write flagged earlier in the same request moves the stream to the write side at its first pull", async () => {
            // The deferred decision is the point: the builder resolved
            // nothing at stream(), so a write between then and the first
            // pull still decides where the cursor opens.
            const state = new RecordingRequestState();
            const split = buildSplitLease({
                naturalSide: ConnectionSide.Read,
                sticky: true,
                container: containerWithGivenRequestState(state),
            });

            await runInTestRequestScope(async () => {
                state.flagStickyWrite("primary");

                await split.lease.acquire(streamStub());
            });

            expect(split.writePool.stats().inUse).toBe(1);
            expect(split.readPool.stats().size).toBe(0);
        });
    });

    describe("what reaches the cursor open", () => {
        test("the batch size the stream asked for is forwarded to the driver's cursor", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            await runInTestRequestScope(async () => await lease.acquire(streamStub()));

            expect(factory.builtConnections[0].openedCursors[0].batchSize).toBe(100);
        });

        test("with nothing marked for encryption and annotations off, the statement reaches the driver untouched", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            await runInTestRequestScope(async () => await lease.acquire(streamStub()));

            expect(factory.builtConnections[0].openedCursors[0].statement).toBe(STATEMENT);
        });

        test("an enabled annotator's comment rides the statement the cursor opens on", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const container = containerWithRequestState();
            const lease = new PooledStreamLease({
                connectionName: "primary",
                statement: STATEMENT,
                batchSize: 100,
                router: new ReadWriteRouter("primary", false, false, container),
                naturalSide: ConnectionSide.Read,
                pinnedSide: null,
                poolForSide: (): ConnectionPool => pool,
                annotator: new StatementAnnotator({ enabled: true, applicationName: "shop" }),
                cipher: new ColumnCipher(container),
            });

            await runInTestRequestScope(async () => await lease.acquire(streamStub()));

            expect(factory.builtConnections[0].openedCursors[0].statement.text).toContain("application='shop'");
        });
    });

    describe("release judges the CONNECTION's health, never the failure's class", () => {
        test("an exhausted stream closes its cursor and returns a usable connection", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            await runInTestRequestScope(async () => await lease.acquire(streamStub()));
            await lease.release(StreamReleaseOutcome.Exhausted, null);

            expect(factory.builtConnections[0].openedCursors[0].isClosed).toBe(true);
            expect(pool.stats()).toMatchObject({ inUse: 0, idle: 1, evictedTotal: 0 });
        });

        test("after a read failure the connection is PROBED, and a failing probe evicts it with the probe as the cause", async () => {
            // A decode failure that killed the connection is
            // indistinguishable by class from an ordinary query failure,
            // so health is decided by asking the connection, not the error.
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            await runInTestRequestScope(async () => await lease.acquire(streamStub()));

            const [connection] = factory.builtConnections;

            connection.scriptPingFailure(new Error("the socket is gone"));

            await lease.release(StreamReleaseOutcome.Failed, new Error("the row could not be decoded"));

            expect(connection.pingCount).toBe(1);
            expect(pool.stats()).toMatchObject({ inUse: 0, idle: 0, size: 0, evictedTotal: 1 });
        });

        test("a connection-class failure skips the cursor close entirely and evicts the corpse", async () => {
            // A native close waits on a ready signal a terminated backend
            // never sends, and there is nothing to probe either.
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            await runInTestRequestScope(async () => await lease.acquire(streamStub()));

            const [connection] = factory.builtConnections;

            await lease.release(
                StreamReleaseOutcome.Failed,
                new ConnectionLostError("the 'primary' stream connection", "the backend was terminated")
            );

            expect(connection.openedCursors[0].isClosed).toBe(false);
            expect(connection.pingCount).toBe(0);
            expect(pool.stats()).toMatchObject({ inUse: 0, size: 0, evictedTotal: 1 });
        });

        test("a connection the driver already announced dead is not closed either, whatever the failure's class", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            await runInTestRequestScope(async () => await lease.acquire(streamStub()));

            const [connection] = factory.builtConnections;

            connection.simulateDeath();
            await lease.release(StreamReleaseOutcome.Failed, new Error("the row could not be decoded"));

            expect(connection.openedCursors[0].isClosed).toBe(false);
            expect(pool.stats()).toMatchObject({ size: 0, evictedTotal: 1 });
        });

        test("a stream that never pulled releases nothing — a lease holds a connection only once it has acquired one", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            await lease.release(StreamReleaseOutcome.Returned, null);

            expect(factory.creationCount).toBe(0);
            expect(pool.stats()).toMatchObject({ size: 0, inUse: 0 });
        });

        test("release is idempotent: a second call returns nothing a second time", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            await runInTestRequestScope(async () => await lease.acquire(streamStub()));
            await lease.release(StreamReleaseOutcome.Returned, null);
            await lease.release(StreamReleaseOutcome.Returned, null);

            expect(factory.builtConnections[0].openedCursors[0].closeCount).toBe(1);
            expect(pool.stats()).toMatchObject({ inUse: 0, idle: 1 });
        });
    });

    describe("the request-settlement leak net", () => {
        test("a stream opened in a live request registers with the invocation's state, and its release clears it", async () => {
            const state = new RecordingRequestState();
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithGivenRequestState(state));
            const stream = streamStub();

            await runInTestRequestScope(async () => {
                await lease.acquire(stream);

                expect(state.registeredStreams).toEqual([stream]);

                await lease.release(StreamReleaseOutcome.Returned, null);
            });

            expect(state.clearedStreams).toEqual([stream]);
        });

        test("outside any request scope nothing is armed and nothing is warned about — the designed frameless case", async () => {
            const state = new RecordingRequestState();
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithGivenRequestState(state));

            await lease.acquire(streamStub());
            await flushTestLogger();

            expect(state.registeredStreams).toEqual([]);
            expect(capturedLogs.records().some((record) => record.message.includes("no leak net"))).toBe(false);

            await lease.release(StreamReleaseOutcome.Returned, null);
        });

        test("a first pull that outlives its request's settlement warns, naming the statement and its parameter count", async () => {
            // The one frameless case that costs a connection: the frame
            // is still there, but its store is gone, so nothing will ever
            // close the stream on the request's behalf.
            const state = new RecordingRequestState();
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithGivenRequestState(state));
            const store = new RequestScopedInstanceStore();

            await runInTestRequestScope(
                async () => {
                    await store.dispose({ outcome: "completed" });
                    await lease.acquire(streamStub());
                },
                { store }
            );

            await flushTestLogger();

            const [warning] = capturedLogs.records().filter((record) => record.message.includes("no leak net will close it"));

            expect(warning.context).toMatchObject({
                connection: "primary",
                sql: "select id from users",
                parameterCount: 0,
            });
            expect(state.registeredStreams).toEqual([]);

            await lease.release(StreamReleaseOutcome.Returned, null);
        });
    });

    describe("an acquire that cannot even check a connection out", () => {
        test("a creation failure leaves the lease holding nothing, and the caller sees the pool's own failure", async () => {
            const creationFailure = new Error("the server refused the connection");
            const factory = new ProgrammedConnectionFactory().queueCreationFailure(creationFailure);
            const pool = buildPool(factory);
            const lease = buildLease(pool, containerWithRequestState());

            const rejection = await runInTestRequestScope(
                async () => await captureRejection(() => lease.acquire(streamStub()))
            );

            expect(rejection).toBe(creationFailure);
            expect(pool.stats()).toMatchObject({ size: 0, inUse: 0 });
        });

        test("a cleanup that fails on the way out is reported, and the caller still receives the acquire's own failure", async () => {
            const armingFailure = new Error("arming is the failure the caller must see");
            const container = containerWithUnresolvableRequestState(armingFailure);
            const factory = new ProgrammedConnectionFactory(
                {},
                (connection) => connection.scriptCursorCloseFailure(new Error("the portal close failed"))
            );
            const pool = buildPool(factory);
            const lease = buildLease(pool, container);

            const rejection = await runInTestRequestScope(
                async () => await captureRejection(() => lease.acquire(streamStub()))
            );

            expect(rejection).toBe(armingFailure);

            await flushTestLogger();

            expect(capturedLogs.records().some(
                (record) => record.message.includes("after a failed acquire also failed")
            )).toBe(true);
        });
    });
});
