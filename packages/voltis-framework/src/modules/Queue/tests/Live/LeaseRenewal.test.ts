import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { ConnectionFailedError } from "#voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { DatabaseClosedError } from "#voltis/modules/Database/Errors/DatabaseClosedError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { UnknownConnectionError } from "#voltis/modules/Database/Errors/UnknownConnectionError";
import { StandaloneConnection } from "#voltis/modules/Database/Standalone/StandaloneConnection";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { StandaloneConnectionTarget } from "#voltis/modules/Database/Types/StandaloneConnectionTarget";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { resetBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { DatabaseLeaseRenewer } from "#voltis/modules/Queue/Drivers/Database/DatabaseLeaseRenewer";
import { LeaseRenewalUnconfirmedError } from "#voltis/modules/Queue/Errors/LeaseRenewalUnconfirmedError";
import type { JobLease } from "#voltis/modules/Queue/Types/JobLease";
import type { DatabaseLeaseRenewalPlan } from "#voltis/modules/Queue/Types/LeaseRenewalPlan";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendCount, backendStates, waitForValue, waitUntil, wireLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveQueueStore } from "#voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { TestJobEnvelopes } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * How a queue worker's lease thread renews leases. The thread has no
 * container, pool or clock, so it gets everything as plain data before it
 * starts: the database driver compiles the one renewal statement once,
 * through the query builder (`leaseRenewalPlan()`), and the Database
 * module resolves the write side of the connection it runs on
 * (`standaloneConnectionTargetFor()`). The thread's `DatabaseLeaseRenewer`
 * runs that statement over a `StandaloneConnection` of its own.
 *
 * What matters, and is pinned here:
 *
 * - **The positions are right.** The plan finds where the job, the worker,
 *   the expiry and the time of the renewal bind by the values it compiled
 *   with, never by reading SQL, and a renewal binds each at its place, so it
 *   renews the job the lease names, for the worker that holds it, and
 *   nothing else.
 * - **Only a live lease is renewed.** A lease that has lapsed by the time
 *   of the renewal answers `lease-lost` even while the job is still
 *   reserved by the worker, since another worker may reclaim it from then.
 * - **Everything that crosses to the thread is plain data**, which a
 *   message port carries unchanged.
 * - **The answers are honest.** One row changed is `settled`, none is
 *   `lease-lost`, and a count the server did not report is
 *   `LeaseRenewalUnconfirmedError`, which the thread reports as a failed
 *   renewal: reading it as a lost lease would stop a job that may still
 *   hold its lease.
 * - **A lost connection is replaced**, at the next renewal, and a
 *   connection that cannot be opened fails the thread's start.
 *
 * Runs only under the open gate (`bun run test:queue:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_lease_renewal" });

const WORKER: string = "renewal-host:5151:0197c0ffee01";

const LEASE: Duration = Duration.ofSeconds(60);

/** A port nothing listens on, so a connection to it is refused at once. */
const REFUSED_PORT = 1;

let store: LiveQueueStore | null = null;

function openStore(): LiveQueueStore
{
    if (store === null)
    {
        throw new Error("The live queue store was not opened: the gate is closed or beforeAll failed.");
    }

    return store;
}

/** Pushes one job and reserves it for `WORKER`, handing back its lease. */
async function reservedLease(sequence: number = 1): Promise<JobLease>
{
    const driver = openStore().driver;

    await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(sequence) }));

    return TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, WORKER, LEASE)).lease;
}

/** The jobs row of `jobId`, as the server holds it. */
async function storedJob(jobId: string): Promise<Readonly<Record<string, unknown>>>
{
    const row = (await openStore().rowsOf("jobs", "id")).find((storedRow) => storedRow["id"] === jobId);

    if (row === undefined)
    {
        throw new Error(`No row in the jobs table holds job ${jobId}.`);
    }

    return row;
}

/**
 * The plan with its connection under an application name of its own, so
 * the server's view of that one connection can be read apart from the
 * store's pool, which shares the store's name.
 */
function underApplicationName(plan: DatabaseLeaseRenewalPlan, applicationName: string): DatabaseLeaseRenewalPlan
{
    return {
        ...plan,
        connection: { ...plan.connection, target: { ...plan.connection.target, applicationName: applicationName } },
    };
}

/**
 * The statement's parameters with the job, the worker, the expiry and the
 * time of the renewal where the plan says they bind. The renewal's time
 * defaults to the framework clock's now, which the reservation's lease was
 * measured from, so the lease is live at it.
 */
function parametersPlacedBy(
    plan: DatabaseLeaseRenewalPlan,
    lease: JobLease,
    reservedUntil: Instant,
    renewedAt: Instant = Clock.now()
): readonly DatabaseValue[]
{
    const parameters: DatabaseValue[] = new Array<DatabaseValue>(plan.parameterCount).fill(null);

    parameters[plan.jobIdParameterIndex] = lease.jobId;
    parameters[plan.workerIdParameterIndex] = lease.workerId;
    parameters[plan.reservedUntilParameterIndex] = reservedUntil;
    parameters[plan.renewedAtParameterIndex] = renewedAt;

    return parameters;
}

/**
 * Whether `value` is made only of what a structured clone carries
 * unchanged: primitives, plain objects and arrays. A class instance or a
 * function would arrive changed, or not at all.
 */
function isPlainData(value: unknown): boolean
{
    if (value === null || ["string", "number", "boolean"].includes(typeof value))
    {
        return true;
    }

    if (Array.isArray(value))
    {
        return value.every((element) => isPlainData(element));
    }

    if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
    {
        return Object.values(value).every((fieldValue) => isPlainData(fieldValue));
    }

    return false;
}

/** What arrives on the other end of a message port, as a worker thread receives it. */
async function afterCrossingAPort(value: unknown): Promise<unknown>
{
    const channel = new MessageChannel();
    const arrival = new Promise<unknown>((resolve) =>
    {
        channel.port2.addEventListener("message", (event) =>
        {
            resolve(event.data);
        }, { once: true });
        // A listener added this way, unlike onmessage, does not start the port.
        channel.port2.start();
    });

    try
    {
        channel.port1.postMessage(value);

        return await arrival;
    }
    finally
    {
        channel.port1.close();
        channel.port2.close();
    }
}

/** The one backend the named application holds, waiting until the server shows exactly one. */
async function onlyBackendPidOf(applicationName: string): Promise<number>
{
    const backends = await waitForValue(
        async () => await backendStates(harness, applicationName),
        (states) => states.length === 1,
        `exactly one backend of '${applicationName}' is on the server`
    );

    return (backends[0] as { readonly pid: number }).pid;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-lease-renewal" });
});

afterAll(async () =>
{
    await store?.close();
    await harness.stop();
});

beforeEach(async () =>
{
    if (store === null)
    {
        return;
    }

    await store.empty();
});

afterEach(() =>
{
    resetBoundClock();
});

describe("DatabaseQueueDriver.leaseRenewalPlan(): the statement the thread runs, compiled once", () =>
{
    liveTest("run with the job, the worker and an expiry at the positions it names, it renews that lease and changes no other column", async () =>
    {
        const lease = await reservedLease();
        const plan = openStore().driver.leaseRenewalPlan(WORKER);
        const before = await storedJob(lease.jobId);
        const reservedUntil = Instant.fromIso("2026-11-12T08:30:00.250Z");
        const connection = await StandaloneConnection.open(plan.connection);

        try
        {
            expect(plan.parameterCount).toBe(4);
            expect([
                plan.jobIdParameterIndex,
                plan.workerIdParameterIndex,
                plan.reservedUntilParameterIndex,
                plan.renewedAtParameterIndex,
            ].toSorted()).toEqual([0, 1, 2, 3]);
            expect(await connection.execute({ text: plan.statementText, parameters: parametersPlacedBy(plan, lease, reservedUntil) })).toBe(1);

            const after = await storedJob(lease.jobId);

            expect(after["reserved_until"]).toEqual(reservedUntil);
            expect({ ...after, reserved_until: null }).toEqual({ ...before, reserved_until: null });

            // Bound for another worker, the same statement changes nothing.
            expect(await connection.execute({
                text: plan.statementText,
                parameters: parametersPlacedBy(plan, { jobId: lease.jobId, workerId: "another-worker" }, Instant.fromIso("2030-01-01T00:00:00.000Z")),
            })).toBe(0);
            expect((await storedJob(lease.jobId))["reserved_until"]).toEqual(reservedUntil);
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("the worker id is bound, never written into the statement: two workers' plans share one text and the same positions", async () =>
    {
        const lease = await reservedLease();
        const quotingWorker = "worker'; drop table jobs; --";
        const plainPlan = openStore().driver.leaseRenewalPlan(WORKER);
        const quotingPlan = openStore().driver.leaseRenewalPlan(quotingWorker);

        expect({ ...quotingPlan, connection: null }).toEqual({ ...plainPlan, connection: null });

        const connection = await StandaloneConnection.open(quotingPlan.connection);

        try
        {
            const changedCount = await connection.execute({
                text: quotingPlan.statementText,
                parameters: parametersPlacedBy(quotingPlan, { jobId: lease.jobId, workerId: quotingWorker }, Instant.fromIso("2030-01-01T00:00:00.000Z")),
            });

            expect(changedCount).toBe(0);
            expect(await openStore().countOf("jobs")).toBe(1);
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("a worker id equal to the job stand-in the plan compiles with is refused, since the two positions could not be told apart", () =>
    {
        const failure = FailureCapture.thrown(
            () => openStore().driver.leaseRenewalPlan("00000000-0000-7000-8000-000000000000"),
            Error
        );

        expect(failure.message).toContain("did not compile to the four parameters its plan binds");
    });

    liveTest("a lease that has lapsed by the renewal's time is not renewed, though the job is still reserved by the worker: at its expiry and after it the statement changes nothing, one millisecond before it renews", async () =>
    {
        const lease = await reservedLease();
        const plan = openStore().driver.leaseRenewalPlan(WORKER);
        const before = await storedJob(lease.jobId);
        const heldUntil = before["reserved_until"];
        const renewedUntil = Instant.fromIso("2030-01-01T00:00:00.000Z");
        const connection = await StandaloneConnection.open(plan.connection);

        if (heldUntil instanceof Instant === false)
        {
            throw new Error(`Expected reserved_until read back as an Instant, but read ${Bun.inspect(heldUntil)}.`);
        }

        try
        {
            // Reservation treats a lease at its expiry as lapsed, so the
            // renewal must too, or both could act on the job at that instant.
            const renewing = async (renewedAt: Instant): Promise<number | null> => await connection.execute({
                text: plan.statementText,
                parameters: parametersPlacedBy(plan, lease, renewedUntil, renewedAt),
            });

            expect(await renewing(heldUntil.plus(Duration.ofSeconds(5)))).toBe(0);
            expect(await renewing(heldUntil)).toBe(0);
            expect(await storedJob(lease.jobId)).toEqual(before);

            expect(await renewing(heldUntil.minus(Duration.ofMilliseconds(1)))).toBe(1);
            expect((await storedJob(lease.jobId))["reserved_until"]).toEqual(renewedUntil);
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("the plan is plain data a thread can receive: posted through a message port it arrives equal", async () =>
    {
        const plan = openStore().driver.leaseRenewalPlan(WORKER);

        expect(isPlainData(plan)).toBe(true);
        expect(await afterCrossingAPort(plan)).toStrictEqual(plan);
    });
});

describe("DatabaseManager.standaloneConnectionTargetFor(): the write side, as plain data", () =>
{
    const SPLIT_ENTRY_OVERRIDES = {
        pool: { acquireTimeoutMs: 4_000 },
        read: { applicationName: "voltis-live-lease-reader", pool: { acquireTimeoutMs: 1_500 } },
        write: { applicationName: "voltis-live-lease-writer", pool: { acquireTimeoutMs: 2_500 } },
    };

    liveTest("resolves the write side of a connection that has a read side, its connect capped by the write pool's acquire window, without opening a socket", async () =>
    {
        const { manager } = wireLiveManager(harness, {
            applicationName: "voltis-live-lease-split",
            withEncryption: false,
            connectionOverrides: SPLIT_ENTRY_OVERRIDES,
        });

        try
        {
            const standaloneTarget: StandaloneConnectionTarget = manager.standaloneConnectionTargetFor("primary");

            expect(standaloneTarget.driverName).toBe("postgres");
            expect({
                connectionName: standaloneTarget.target.connectionName,
                side: standaloneTarget.target.side,
                applicationName: standaloneTarget.target.applicationName,
                connectTimeoutMs: standaloneTarget.target.connectTimeoutMs,
                database: standaloneTarget.target.database,
                searchPath: standaloneTarget.target.searchPath,
            }).toEqual({
                connectionName: "primary",
                side: "write",
                applicationName: "voltis-live-lease-writer",
                connectTimeoutMs: 2_500,
                database: LiveDatabaseHarness.DATABASE_NAME,
                searchPath: [harness.schemaName, "public"],
            });
            expect(await backendCount(harness, "voltis-live-lease-writer")).toBe(0);
            expect(await backendCount(harness, "voltis-live-lease-reader")).toBe(0);

            expect(isPlainData(standaloneTarget)).toBe(true);
            expect(await afterCrossingAPort(standaloneTarget)).toStrictEqual(standaloneTarget);
        }
        finally
        {
            await manager.shutdown();
        }
    });

    liveTest("a StandaloneConnection opened from it lands on the write side", async () =>
    {
        const { manager } = wireLiveManager(harness, {
            applicationName: "voltis-live-lease-split-open",
            withEncryption: false,
            connectionOverrides: SPLIT_ENTRY_OVERRIDES,
        });
        const connection = await StandaloneConnection.open(manager.standaloneConnectionTargetFor("primary"));

        try
        {
            expect(await backendCount(harness, "voltis-live-lease-writer")).toBe(1);
            expect(await backendCount(harness, "voltis-live-lease-reader")).toBe(0);
        }
        finally
        {
            await connection.close();
            await manager.shutdown();
        }
    });

    liveTest.each(["replica", "constructor", "toString", "__proto__", "hasOwnProperty"])(
        "a connection named '%s', which the app does not declare, is refused with UnknownConnectionError naming the ones it does",
        async (connectionName) =>
        {
            const { manager } = wireLiveManager(harness, { applicationName: "voltis-live-lease-unknown", withEncryption: false });

            try
            {
                const failure = FailureCapture.thrown(() => manager.standaloneConnectionTargetFor(connectionName), UnknownConnectionError);

                expect(failure.connectionName).toBe(connectionName);
                expect(failure.configuredConnectionNames).toEqual(["primary"]);
            }
            finally
            {
                await manager.shutdown();
            }
        }
    );

    liveTest("after the manager has shut down it is refused with DatabaseClosedError, as every other way to a connection is", async () =>
    {
        const { manager } = wireLiveManager(harness, { applicationName: "voltis-live-lease-closed", withEncryption: false });

        await manager.shutdown();

        const failure = FailureCapture.thrown(() => manager.standaloneConnectionTargetFor("primary"), DatabaseClosedError);

        expect(failure.connectionName).toBe("primary");
    });
});

describe("DatabaseLeaseRenewer: one renewal at a time, over a connection of its own", () =>
{
    liveTest("renew() answers settled and moves the lease to the system's time plus its lease, whatever the framework clock says, since no clock is bound in the thread", async () =>
    {
        // The framework clock is decades ahead, so the job's lease, measured
        // from it, is live at the system's time, and a renewal that read the
        // framework clock would land in 2100.
        Clock.bind(new FrozenClock(Instant.fromIso("2100-01-01T00:00:00.000Z")));

        const lease = await reservedLease();
        const renewer = new DatabaseLeaseRenewer(openStore().driver.leaseRenewalPlan(WORKER), 45_000);

        try
        {
            const earliest = Instant.now().toEpochMilliseconds() + 45_000;

            expect(await renewer.renew(lease)).toBe("settled");

            const latest = Instant.now().toEpochMilliseconds() + 45_000;
            const renewedUntil = (await storedJob(lease.jobId))["reserved_until"];

            if (renewedUntil instanceof Instant === false)
            {
                throw new Error(`Expected reserved_until read back as an Instant, but read ${Bun.inspect(renewedUntil)}.`);
            }

            expect(renewedUntil.toEpochMilliseconds()).toBeGreaterThanOrEqual(earliest);
            expect(renewedUntil.toEpochMilliseconds()).toBeLessThanOrEqual(latest);
        }
        finally
        {
            await renewer.close();
        }
    });

    liveTest("renew() answers lease-lost and changes nothing for a lease that lapsed by the system's time, though no other worker has reclaimed the job", async () =>
    {
        // The framework clock is years behind, so the job's lease, measured
        // from it, had lapsed long before the system's time.
        Clock.bind(new FrozenClock(Instant.fromIso("2020-01-01T00:00:00.000Z")));

        const lease = await reservedLease();
        const renewer = new DatabaseLeaseRenewer(openStore().driver.leaseRenewalPlan(WORKER), 45_000);
        const before = await storedJob(lease.jobId);

        try
        {
            expect(before["reserved_by"]).toBe(WORKER);
            expect(await renewer.renew(lease)).toBe("lease-lost");
            expect(await storedJob(lease.jobId)).toEqual(before);
        }
        finally
        {
            await renewer.close();
        }
    });

    liveTest("renew() answers lease-lost and changes nothing when no row matches: another worker's lease, a job no row holds, a job already finished", async () =>
    {
        const lease = await reservedLease();
        const finishedLease = await reservedLease(2);
        const renewer = new DatabaseLeaseRenewer(openStore().driver.leaseRenewalPlan(WORKER), 45_000);

        await openStore().driver.finish(finishedLease, { durationMs: 3 });

        const before = await openStore().rowsOf("jobs", "id");
        const finishedBefore = await openStore().rowsOf("finished", "id");

        try
        {
            expect(await renewer.renew({ jobId: lease.jobId, workerId: "another-host:1:0197ffffffff" })).toBe("lease-lost");
            expect(await renewer.renew({ jobId: TestJobEnvelopes.idAt(99), workerId: WORKER })).toBe("lease-lost");
            expect(await renewer.renew(finishedLease)).toBe("lease-lost");
            expect(await openStore().rowsOf("jobs", "id")).toEqual(before);
            expect(await openStore().rowsOf("finished", "id")).toEqual(finishedBefore);
        }
        finally
        {
            await renewer.close();
        }
    });

    liveTest("a count the database did not report is LeaseRenewalUnconfirmedError naming the job, never lease-lost, and the next renewal goes ahead", async () =>
    {
        const lease = await reservedLease();
        const renewer = new DatabaseLeaseRenewer(openStore().driver.leaseRenewalPlan(WORKER), 45_000);
        const before = await storedJob(lease.jobId);

        await renewer.open();

        // A real UPDATE always reports its count, so the missing count is
        // stood in on the connection's execute(); the renewer, its plan and
        // its open connection are real.
        const uncountedExecute = spyOn(StandaloneConnection.prototype, "execute").mockResolvedValue(null);

        try
        {
            const failure = await FailureCapture.rejection(async () => await renewer.renew(lease), LeaseRenewalUnconfirmedError);

            expect(failure.code).toBe("queue-lease-renewal-unconfirmed");
            expect(failure.jobId).toBe(lease.jobId);
            expect(failure.message).toContain("the database reported no count of the rows the renewal changed");
            expect(uncountedExecute).toHaveBeenCalledTimes(1);
        }
        finally
        {
            uncountedExecute.mockRestore();
        }

        try
        {
            expect(await storedJob(lease.jobId)).toEqual(before);
            expect(await renewer.renew(lease)).toBe("settled");
        }
        finally
        {
            await renewer.close();
        }
    });

    liveTest("every renewal runs the plan's one statement, binding the job, the worker and a fresh expiry at the plan's positions", async () =>
    {
        const lease = await reservedLease();
        const plan = openStore().driver.leaseRenewalPlan(WORKER);
        const renewer = new DatabaseLeaseRenewer(plan, 45_000);
        const recordedExecute = spyOn(StandaloneConnection.prototype, "execute");

        try
        {
            await renewer.renew(lease);
            await renewer.renew(lease);

            const statements = recordedExecute.mock.calls.map(([statement]) => statement);

            expect(statements).toHaveLength(2);

            for (const statement of statements)
            {
                expect(statement.text).toBe(plan.statementText);
                expect(statement.parameters).toHaveLength(4);
                expect(statement.parameters[plan.jobIdParameterIndex]).toBe(lease.jobId);
                expect(statement.parameters[plan.workerIdParameterIndex]).toBe(WORKER);

                const reservedUntil = statement.parameters[plan.reservedUntilParameterIndex];
                const renewedAt = statement.parameters[plan.renewedAtParameterIndex];

                if (reservedUntil instanceof Instant === false || renewedAt instanceof Instant === false)
                {
                    throw new Error("Expected the expiry and the time of the renewal bound as Instants.");
                }

                // The lease is measured from the same instant it is checked at.
                expect(reservedUntil.toEpochMilliseconds() - renewedAt.toEpochMilliseconds()).toBe(45_000);
            }
        }
        finally
        {
            recordedExecute.mockRestore();
            await renewer.close();
        }
    });

    liveTest("open() connects at once, so a thread that cannot reach the database fails at its start, as the Database module reports it", async () =>
    {
        const plan = openStore().driver.leaseRenewalPlan(WORKER);
        const unreachablePlan: DatabaseLeaseRenewalPlan = {
            ...plan,
            connection: { ...plan.connection, target: { ...plan.connection.target, port: REFUSED_PORT } },
        };
        const renewer = new DatabaseLeaseRenewer(unreachablePlan, 45_000);

        const failure = await FailureCapture.rejection(async () => await renewer.open(), ConnectionFailedError);

        expect(failure.message).toContain(`@localhost:${REFUSED_PORT}/voltis_test`);
        await renewer.close();
    });

    liveTest("a connection whose backend was terminated is replaced at the next renewal, which goes ahead on a new backend", async () =>
    {
        const applicationName = "voltis-live-lease-renewer-replaced";
        const lease = await reservedLease();
        const renewer = new DatabaseLeaseRenewer(underApplicationName(openStore().driver.leaseRenewalPlan(WORKER), applicationName), 45_000);
        const connectionOpens = spyOn(StandaloneConnection, "open");

        try
        {
            await renewer.open();

            const firstConnection = await (connectionOpens.mock.results[0]?.value as Promise<StandaloneConnection>);
            const firstBackendPid = await onlyBackendPidOf(applicationName);

            await harness.terminateBackend(firstBackendPid);
            await waitUntil(() => firstConnection.isUsable === false, "the renewer's connection to see that its backend was terminated");

            expect(await renewer.renew(lease)).toBe("settled");
            expect(connectionOpens).toHaveBeenCalledTimes(2);
            expect(await onlyBackendPidOf(applicationName)).not.toBe(firstBackendPid);
        }
        finally
        {
            connectionOpens.mockRestore();
            await renewer.close();
        }
    });

    liveTest("close() closes its connection, so its backend leaves the server; closing again, or closing a renewer never opened, does nothing", async () =>
    {
        const applicationName = "voltis-live-lease-renewer-closed";
        const plan = underApplicationName(openStore().driver.leaseRenewalPlan(WORKER), applicationName);
        const renewer = new DatabaseLeaseRenewer(plan, 45_000);

        await renewer.open();
        expect(await backendCount(harness, applicationName)).toBe(1);

        await renewer.close();
        await waitUntil(async () => await backendCount(harness, applicationName) === 0, "the closed renewer's backend to leave");

        await renewer.close();
        await new DatabaseLeaseRenewer(plan, 45_000).close();
        expect(await backendCount(harness, applicationName)).toBe(0);
    });
});

describe("StandaloneConnection: one connection outside the pools, never reconnected", () =>
{
    /** A standalone connection to the test file's schema, under an application name of the case's own. */
    async function openStandalone(applicationName: string): Promise<StandaloneConnection>
    {
        return await StandaloneConnection.open({
            driverName: "postgres",
            target: harness.connectionTarget({ applicationName: applicationName }),
        });
    }

    liveTest("execute() answers the rows a statement changed, 0 when it changed none, and null for a statement that reports no count", async () =>
    {
        await openStore().driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await openStore().driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) }));

        const connection = await openStandalone("voltis-live-standalone-counts");

        try
        {
            const updateByQueue = "update jobs set last_error = $1 where queue = $2";

            expect(await connection.execute({ text: updateByQueue, parameters: ["counted", "default"] })).toBe(2);
            expect(await connection.execute({ text: updateByQueue, parameters: ["counted", "no-such-queue"] })).toBe(0);
            expect(await connection.execute({ text: "set statement_timeout to 0", parameters: [] })).toBe(null);
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("a statement that fails for any other reason leaves it usable for the next one", async () =>
    {
        await openStore().driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

        const connection = await openStandalone("voltis-live-standalone-error");

        try
        {
            const failure = await FailureCapture.rejection(
                async () => await connection.execute({ text: "select 1 / $1::int", parameters: [0] }),
                QueryExecutionError
            );

            expect(failure.sqlState).toBe("22012");
            expect(connection.isUsable).toBe(true);
            expect(await connection.execute({ text: "update jobs set last_error = $1", parameters: ["after the error"] })).toBe(1);
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("once its backend is terminated it is marked unusable, and a statement on it rejects as a lost connection", async () =>
    {
        const applicationName = "voltis-live-standalone-terminated";
        const connection = await openStandalone(applicationName);

        try
        {
            await harness.terminateBackend(await onlyBackendPidOf(applicationName));
            await waitUntil(() => connection.isUsable === false, "the connection to see that its backend was terminated");

            await FailureCapture.rejection(
                async () => await connection.execute({ text: "select 1", parameters: [] }),
                ConnectionLostError
            );
            expect(connection.isUsable).toBe(false);
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("a statement during which the server ends the session rejects as a lost connection, and leaves it unusable at once", async () =>
    {
        const connection = await openStandalone("voltis-live-standalone-ended");

        try
        {
            await FailureCapture.rejection(
                async () => await connection.execute({ text: "select pg_terminate_backend(pg_backend_pid())", parameters: [] }),
                ConnectionLostError
            );
            expect(connection.isUsable).toBe(false);
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("close() marks it unusable at once, and its backend leaves the server", async () =>
    {
        const applicationName = "voltis-live-standalone-closed";
        const connection = await openStandalone(applicationName);

        expect(connection.isUsable).toBe(true);
        expect(await backendCount(harness, applicationName)).toBe(1);

        await connection.close();

        expect(connection.isUsable).toBe(false);
        await waitUntil(async () => await backendCount(harness, applicationName) === 0, "the closed connection's backend to leave");
    });
});
