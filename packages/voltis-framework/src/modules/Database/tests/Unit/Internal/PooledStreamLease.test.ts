import { afterEach, describe, expect, test } from "bun:test";

import { ColumnCipher } from "@voltis/modules/Database/Query/Execution/ColumnCipher";
import { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { PooledStreamLease } from "@voltis/modules/Database/Internal/PooledStreamLease";
import { ProgrammedConnectionFactory } from "@voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import { StatementAnnotator } from "@voltis/modules/Database/Query/Execution/StatementAnnotator";
import { StreamReleaseOutcome } from "@voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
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

/** The same registration the framework module makes — arming succeeds. */
function containerWithRequestState(): ServiceContainer
{
    const container = createTestServiceContainer();

    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    return container;
}

function buildLease(pool: ConnectionPool, container: ServiceContainer): PooledStreamLease
{
    return new PooledStreamLease({
        connectionName: "primary",
        statement: STATEMENT,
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
        test("a query-class open failure on a healthy connection still returns it to the pool — and the rejection is the open failure", async () => {
            const factory = new ProgrammedConnectionFactory();
            const pool = buildPool(factory);
            // Stacked text is refused at the cursor open by the driver
            // contract (42601) — a failure that says nothing about the
            // connection's health, so the connection must come back
            // usable rather than evicted or stranded.
            const lease = new PooledStreamLease({
                connectionName: "primary",
                statement: { text: "select 1; select 2", parameters: [] },
                batchSize: 100,
                router: new ReadWriteRouter("primary", false, false, containerWithRequestState()),
                naturalSide: ConnectionSide.Read,
                pinnedSide: null,
                poolForSide: (): ConnectionPool => pool,
                annotator: StatementAnnotator.disabled(),
                cipher: new ColumnCipher(containerWithRequestState()),
            });

            await expect(lease.acquire(streamStub())).rejects.toThrow("cannot insert multiple commands");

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
});
