import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { SystemClock } from "#voltis/modules/DateTime/SystemClock";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import type { DatabaseQueueDriver } from "#voltis/modules/Queue/Drivers/Database/DatabaseQueueDriver";
import { JobRowReader } from "#voltis/modules/Queue/Drivers/Database/JobRowReader";
import { QueueValueDomain } from "#voltis/modules/Queue/Internal/QueueValueDomain";
import type { JobReservation } from "#voltis/modules/Queue/Types/JobReservation";
import type { StartClaim } from "#voltis/modules/Queue/Types/JobSettlement";
import type { QueueSelection } from "#voltis/modules/Queue/Types/QueueSelection";
import type { ReservationResult } from "#voltis/modules/Queue/Types/ReservationResult";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveQueueStore } from "#voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { TestJobEnvelopes } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * How the database driver hands out jobs, on real Postgres: one statement
 * (one per queue, for a named selection) that picks the oldest ready row
 * under `FOR UPDATE SKIP LOCKED`, counts the attempt, takes the lease and
 * records the wait, and hands back what the worker needs to decide what to
 * do with the job.
 *
 * Every worker of a queue runs this statement, so whatever it does wrong it
 * does to every job: a row claimed twice runs twice, and a row taken out of
 * order starves an older one. A row the statement fails on stays the oldest
 * row, which every worker picks next, so the whole queue stops; and a row
 * the driver could not decode after taking its lease would be held, on
 * every reclaim, with no worker ever seeing it to fail it. The rows the
 * queue never writes (hand-edited times, counts and texts) are here for
 * those last two reasons.
 *
 * The framework clock is frozen for each case, since the driver reads its
 * `now` there, so leases, waits and due times are exact.
 *
 * Runs only under the open gate (`bun run test:queue:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_reservation" });

const RESERVATION_START = Instant.fromIso("2026-11-10T12:00:00.000Z");
const LEASE = Duration.ofSeconds(60);
const EVERY_QUEUE: QueueSelection = { kind: "every-queue" };

/** One millisecond short of a lease, the last instant it still holds. */
const JUST_UNDER_LEASE = Duration.ofMilliseconds(LEASE.toMilliseconds() - 1);

/** Room for eight racing reservers, with some to spare. */
const RACE_POOL_SIZE = 12;

/** The column's own limits, which only a hand edit can reach. */
const INTEGER_COLUMN_MAXIMUM = 2_147_483_647;
const INTEGER_COLUMN_MINIMUM = -2_147_483_648;

let openedStore: LiveQueueStore | null = null;

function requireStore(): LiveQueueStore
{
    if (openedStore === null)
    {
        throw new Error("The live queue store was not opened, so there are no tables to reserve from.");
    }

    return openedStore;
}

/** `count` drivers over the store's tables, as that many workers would hold. */
function workerDrivers(count: number): readonly DatabaseQueueDriver[]
{
    return Array.from({ length: count }, () => requireStore().anotherDriver());
}

/** The reservation a driver answered, failing the test on any other answer. */
function reservationOf(result: ReservationResult): JobReservation
{
    return TestJobEnvelopes.reservationOf(result);
}

/** The lease a reservation answered `invalid` with, failing the test on any other answer. */
function invalidAnswerOf(result: ReservationResult): Extract<ReservationResult, { outcome: "invalid" }>
{
    if (result.outcome !== "invalid")
    {
        throw new Error(`Expected the row to be answered invalid, but the driver answered '${result.outcome}'.`);
    }

    return result;
}

/** Changes one stored row by hand, as only a person editing the table could. */
async function handEdit(jobId: string, assignments: string, parameters: readonly DatabaseValue[] = []): Promise<void>
{
    const store = requireStore();

    await harness.adminExecute(`update ${store.qualifiedName("jobs")} set ${assignments} where id = $1`, [jobId, ...parameters]);
}

type StoredLease = {
    readonly attempts: number;
    readonly reservedBy: string | null;
    readonly reservedAtMs: string | null;
    readonly reservedUntilMs: string | null;
    readonly waitMs: string | null;
    readonly hasStarted: boolean;
};

/**
 * What the row holds of its lease, read through the admin connection with
 * every time as epoch milliseconds in text, so a hand-edited time reads
 * without decoding it.
 */
async function storedLeaseOf(jobId: string): Promise<StoredLease>
{
    const store = requireStore();
    const result = await harness.adminExecute(
        `select attempts, reserved_by,
            case when isfinite(reserved_at) then round(extract(epoch from reserved_at) * 1000)::bigint::text end as reserved_at_ms,
            case when isfinite(reserved_until) then round(extract(epoch from reserved_until) * 1000)::bigint::text end as reserved_until_ms,
            wait_ms::text as wait_ms,
            started_at is not null as has_started
        from ${store.qualifiedName("jobs")} where id = $1`,
        [jobId]
    );
    const row = result.rows[0];

    if (row === undefined)
    {
        throw new Error(`The jobs table holds no row ${jobId}.`);
    }

    return {
        attempts: row["attempts"] as number,
        reservedBy: row["reserved_by"] as string | null,
        reservedAtMs: row["reserved_at_ms"] as string | null,
        reservedUntilMs: row["reserved_until_ms"] as string | null,
        waitMs: row["wait_ms"] as string | null,
        hasStarted: row["has_started"] as boolean,
    };
}

/**
 * How many rows no worker holds, read through the store's pool rather than
 * the harness's single admin connection, since racing workers ask at once.
 */
async function unheldRowCount(): Promise<number>
{
    const store = requireStore();

    return await store.connection.scalar<number>(`select count(*)::int from ${store.qualifiedName("jobs")} where reserved_by is null`);
}

/**
 * The instant a JavaScript `Date` parses an ISO string to, for the years
 * past 9999 and before the common era that `Instant.fromIso()` does not
 * parse.
 */
function instantOfExtendedIso(isoText: string): Instant
{
    const epochMilliseconds = Date.parse(isoText);

    if (Number.isNaN(epochMilliseconds))
    {
        throw new Error(`'${isoText}' is not an ISO time a Date parses.`);
    }

    return Instant.fromEpochMilliseconds(epochMilliseconds);
}

/**
 * Queues 32 jobs on the default queue over four available times, stored in
 * a scrambled order (a stride coprime to 32 visits every sequence once), and
 * answers the ids in the order the oldest-first rule takes them: by
 * available time, then by id.
 */
async function queueScrambledJobs(): Promise<readonly string[]>
{
    const store = requireStore();
    const availableTimes = [
        RESERVATION_START.minus(Duration.ofMinutes(3)),
        RESERVATION_START.minus(Duration.ofMinutes(1)),
        RESERVATION_START.minus(Duration.ofMilliseconds(1)),
        RESERVATION_START,
    ];
    const queued: { readonly id: string; readonly availableAt: Instant }[] = [];

    for (let step = 0; step < 32; step += 1)
    {
        const sequence = (step * 13) % 32;
        const availableAt = availableTimes[sequence % availableTimes.length] ?? RESERVATION_START;

        queued.push({ id: TestJobEnvelopes.idAt(sequence), availableAt: availableAt });
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(sequence), availableAt: availableAt }));
    }

    const oldestFirst = (left: typeof queued[number], right: typeof queued[number]): number =>
        left.availableAt.toEpochMilliseconds() - right.availableAt.toEpochMilliseconds() || left.id.localeCompare(right.id);

    return [...queued].sort(oldestFirst).map((job) => job.id);
}

/** Reserves until the driver answers none, and answers the ids in the order they were taken. */
async function takeEveryJob(selection: QueueSelection): Promise<readonly string[]>
{
    const store = requireStore();
    const takenOrder: string[] = [];

    for (;;)
    {
        const result = await store.driver.reserve(selection, "worker", LEASE);

        if (result.outcome === "none")
        {
            return takenOrder;
        }

        takenOrder.push(reservationOf(result).envelope.id);
    }
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    openedStore = await LiveQueueStore.open(harness, {
        applicationName: "voltis-live-queue-reservation",
        connectionOverrides: { pool: { min: 0, max: RACE_POOL_SIZE } },
    });
});

afterAll(async () =>
{
    await openedStore?.close();
    await harness.stop();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    // Bound by class, so Clock.travel() moves this file's own frozen clock.
    Clock.bind(new FrozenClock(RESERVATION_START));
    await requireStore().empty();
});

afterEach(() =>
{
    Clock.bind(new SystemClock());
});

describe("Reservation — workers racing for the same rows", () =>
{
    liveTest("eight workers draining 400 jobs together claim each exactly once, and each claim is the one the row records", async () =>
    {
        const store = requireStore();
        const jobCount = 400;

        for (let sequence = 0; sequence < jobCount; sequence += 1)
        {
            await store.driver.push(TestJobEnvelopes.of({
                id: TestJobEnvelopes.idAt(sequence),
                availableAt: RESERVATION_START.minus(Duration.ofSeconds(1)),
            }));
        }

        const claimsByJob = new Map<string, string[]>();
        let reservationsInFlight = 0;
        let mostReservationsInFlight = 0;

        const drainAs = async (driver: DatabaseQueueDriver, workerId: string): Promise<void> =>
        {
            for (;;)
            {
                reservationsInFlight += 1;
                mostReservationsInFlight = Math.max(mostReservationsInFlight, reservationsInFlight);
                const result = await driver.reserve(EVERY_QUEUE, workerId, LEASE);
                reservationsInFlight -= 1;

                if (result.outcome === "reserved")
                {
                    const claimants = claimsByJob.get(result.reservation.envelope.id) ?? [];

                    claimsByJob.set(result.reservation.envelope.id, [...claimants, workerId]);

                    continue;
                }

                // SKIP LOCKED answers none while a rival still holds a row it is
                // claiming, so a worker stops only when no row is left unheld.
                if (await unheldRowCount() === 0)
                {
                    return;
                }
            }
        };

        await Promise.all(workerDrivers(8).map(async (driver, workerIndex) => await drainAs(driver, `racer-${workerIndex}`)));

        const claimedTwice = [...claimsByJob.entries()].filter(([, claimants]) => claimants.length !== 1);

        expect(claimsByJob.size).toBe(jobCount);
        expect(claimedTwice).toEqual([]);
        // The reservations really were in flight together, not one after another.
        expect(mostReservationsInFlight).toBeGreaterThan(1);

        const storedRows = await store.rowsOf("jobs", "id");

        for (const storedRow of storedRows)
        {
            const jobId = storedRow["id"] as string;

            expect(storedRow["attempts"]).toBe(1);
            expect(storedRow["reserved_by"]).toBe(claimsByJob.get(jobId)?.[0] ?? null);
        }
    }, 60_000);

    liveTest("eight workers racing for one job: one takes it and seven answer none, round after round", async () =>
    {
        const drivers = workerDrivers(8);

        for (let round = 0; round < 20; round += 1)
        {
            const jobId = TestJobEnvelopes.idAt(round);

            await requireStore().driver.push(TestJobEnvelopes.of({ id: jobId }));

            const results = await Promise.all(drivers.map(async (driver, workerIndex) =>
                await driver.reserve(EVERY_QUEUE, `round-${round}-racer-${workerIndex}`, LEASE)
            ));
            const winners = results.filter((result) => result.outcome === "reserved").map((result) => reservationOf(result));

            expect(winners.map((winner) => winner.envelope.id)).toEqual([jobId]);
            expect(results.filter((result) => result.outcome === "none")).toHaveLength(7);
            expect((await storedLeaseOf(jobId)).reservedBy).toBe(winners[0]?.lease.workerId ?? null);
        }
    }, 30_000);

    liveTest("a live lease is left alone by eight workers racing for it, and the row keeps its holder and expiry", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        const held = reservationOf(await store.driver.reserve(EVERY_QUEUE, "holder", LEASE));

        Clock.travel(JUST_UNDER_LEASE);

        const results = await Promise.all(workerDrivers(8).map(async (driver, workerIndex) =>
            await driver.reserve(EVERY_QUEUE, `rival-${workerIndex}`, LEASE)
        ));

        expect(results.map((result) => result.outcome)).toEqual(Array.from({ length: 8 }, () => "none"));
        expect(await storedLeaseOf(held.lease.jobId)).toEqual({
            attempts: 1,
            reservedBy: "holder",
            reservedAtMs: String(RESERVATION_START.toEpochMilliseconds()),
            reservedUntilMs: String(RESERVATION_START.plus(LEASE).toEpochMilliseconds()),
            waitMs: "0",
            hasStarted: false,
        });
    });
});

describe("Reservation — a row another session has locked", () =>
{
    liveTest("is skipped rather than waited for, so one slow statement holding a job's row never stalls a worker", async () =>
    {
        const store = requireStore();
        const lockedId = TestJobEnvelopes.idAt(1);
        const nextId = TestJobEnvelopes.idAt(2);
        const lockingConnection = await harness.openConnection({ applicationName: "voltis-live-queue-reservation-lock" });

        await store.driver.push(TestJobEnvelopes.of({ id: lockedId, availableAt: RESERVATION_START.minus(Duration.ofMinutes(1)) }));
        await store.driver.push(TestJobEnvelopes.of({ id: nextId }));

        try
        {
            await lockingConnection.executeRaw("begin");
            await lockingConnection.execute({ text: `select id from ${store.qualifiedName("jobs")} where id = $1 for update`, parameters: [lockedId] });

            const pendingReservation = store.driver.reserve(EVERY_QUEUE, "worker", LEASE);

            expect(await PromiseSettlement.settledWithin(pendingReservation, 2_000)).toBe(true);
            expect(reservationOf(await pendingReservation).envelope.id).toBe(nextId);
        }
        finally
        {
            await lockingConnection.executeRaw("rollback");
            await lockingConnection.close();
        }

        // With the lock gone, the older row is the next taken.
        expect(reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE)).envelope.id).toBe(lockedId);
    });
});

describe("Reservation — which job a worker takes next", () =>
{
    liveTest("the oldest ready job goes first: by its available time, then by its time-ordered id, whatever order the rows were stored in", async () =>
    {
        const expectedOrder = await queueScrambledJobs();

        expect(await takeEveryJob(EVERY_QUEUE)).toEqual(expectedOrder);
    });

    liveTest("the order is the statement's own, not the indexes': with the queue's indexes dropped, every queue and a named one are still served oldest first", async () =>
    {
        const store = requireStore();

        await harness.adminExecuteRaw(
            `drop index "${harness.schemaName}"."${store.names.jobs}_available_idx", "${harness.schemaName}"."${store.names.jobs}_queue_available_idx"`
        );

        try
        {
            const expectedOrder = await queueScrambledJobs();

            expect(await takeEveryJob(EVERY_QUEUE)).toEqual(expectedOrder);

            await store.empty();
            const expectedNamedOrder = await queueScrambledJobs();

            expect(await takeEveryJob({ kind: "named", queues: ["default"] })).toEqual(expectedNamedOrder);
        }
        finally
        {
            await store.installer.install();
        }
    });

    liveTest("jobs queued at the same time go in the order their ids were made, as the framework's own UUIDv7 ids record it", async () =>
    {
        const store = requireStore();
        // The order JobEnvelopeFactory makes ids in, which is the order the jobs were queued.
        const idsInQueuedOrder = Array.from({ length: 12 }, () => Bun.randomUUIDv7());

        for (const jobId of [...idsInQueuedOrder].reverse())
        {
            await store.driver.push(TestJobEnvelopes.of({ id: jobId }));
        }

        const takenOrder: string[] = [];

        for (let index = 0; index < idsInQueuedOrder.length; index += 1)
        {
            takenOrder.push(reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE)).envelope.id);
        }

        expect(takenOrder).toEqual(idsInQueuedOrder);
    });

    liveTest("a job comes due at the instant its available time is reached, never a millisecond before, and waited nothing", async () =>
    {
        const store = requireStore();
        const dueAt = RESERVATION_START.plus(Duration.ofSeconds(10));

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), availableAt: dueAt }));

        Clock.travel(Duration.ofMilliseconds(9_999));
        expect((await store.driver.reserve(EVERY_QUEUE, "early", LEASE)).outcome).toBe("none");

        Clock.travel(Duration.ofMilliseconds(1));
        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "on-time", LEASE));

        expect(reservation.envelope.availableAt.equals(dueAt)).toBe(true);
        expect(reservation.waitMs).toBe(0);
    });

    liveTest("a worker's named selection takes from voltis first, then each queue in the order named, whatever their ages", async () =>
    {
        const store = requireStore();

        // The oldest job is on the last queue named, the newest on voltis.
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: "low", availableAt: RESERVATION_START.minus(Duration.ofHours(2)) }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "high", availableAt: RESERVATION_START.minus(Duration.ofHours(1)) }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(3), queue: "high", availableAt: RESERVATION_START.minus(Duration.ofMinutes(30)) }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(4), queue: QueueValueDomain.INTERNAL_QUEUE_NAME }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(5), queue: "unnamed", availableAt: RESERVATION_START.minus(Duration.ofDays(1)) }));

        // What QueueWorker builds from `--queue=high,low`.
        const selection: QueueSelection = { kind: "named", queues: [QueueValueDomain.INTERNAL_QUEUE_NAME, "high", "low"] };
        const takenQueues: string[] = [];

        for (let index = 0; index < 4; index += 1)
        {
            takenQueues.push(reservationOf(await store.driver.reserve(selection, "worker", LEASE)).envelope.queue);
        }

        // Strict priority: low waits until high is empty, and a queue not named is never taken.
        expect(takenQueues).toEqual([QueueValueDomain.INTERNAL_QUEUE_NAME, "high", "high", "low"]);
        expect((await store.driver.reserve(selection, "worker", LEASE)).outcome).toBe("none");
        expect((await storedLeaseOf(TestJobEnvelopes.idAt(5))).reservedBy).toBe(null);
    });

    liveTest("a later queue in a named selection is reached when the earlier ones hold only jobs that are held or not yet due", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: "high" }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "high", availableAt: RESERVATION_START.plus(Duration.ofMinutes(5)) }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(3), queue: "low" }));

        const selection: QueueSelection = { kind: "named", queues: ["high", "low"] };

        expect(reservationOf(await store.driver.reserve(selection, "first", LEASE)).envelope.id).toBe(TestJobEnvelopes.idAt(1));
        expect(reservationOf(await store.driver.reserve(selection, "second", LEASE)).envelope.id).toBe(TestJobEnvelopes.idAt(3));
        expect((await store.driver.reserve(selection, "third", LEASE)).outcome).toBe("none");
    });

    liveTest("a refused row on an earlier queue of a named selection is answered invalid with its lease, never passed over for a later queue", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: "high" }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "low" }));
        await handEdit(TestJobEnvelopes.idAt(1), "max_attempts = 0");

        const selection: QueueSelection = { kind: "named", queues: ["high", "low"] };

        // Passed over, the row would stay held by a worker that never heard of it.
        expect(invalidAnswerOf(await store.driver.reserve(selection, "worker", LEASE)).lease.jobId).toBe(TestJobEnvelopes.idAt(1));
        expect(reservationOf(await store.driver.reserve(selection, "worker", LEASE)).envelope.id).toBe(TestJobEnvelopes.idAt(2));
    });

    liveTest("a named selection naming no queues takes nothing, though jobs are ready", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

        expect((await store.driver.reserve({ kind: "named", queues: [] }, "worker", LEASE)).outcome).toBe("none");
        expect((await storedLeaseOf(TestJobEnvelopes.idAt(1))).reservedBy).toBe(null);
    });

    liveTest("a worker of every queue takes the framework's voltis jobs by their age, with every other queue's", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: QueueValueDomain.INTERNAL_QUEUE_NAME }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "default", availableAt: RESERVATION_START.minus(Duration.ofMinutes(2)) }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(3), queue: "emails", availableAt: RESERVATION_START.minus(Duration.ofMinutes(1)) }));

        const takenQueues: string[] = [];

        for (let index = 0; index < 3; index += 1)
        {
            takenQueues.push(reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE)).envelope.queue);
        }

        expect(takenQueues).toEqual(["default", "emails", QueueValueDomain.INTERNAL_QUEUE_NAME]);
    });
});

describe("Reservation — lapsed leases and counted attempts", () =>
{
    liveTest("a lapsed lease is reclaimed at the instant it ends, the crashed attempt still counted and its owner handed back", async () =>
    {
        const store = requireStore();
        const [crashing, rescuing] = workerDrivers(2) as [DatabaseQueueDriver, DatabaseQueueDriver];

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        reservationOf(await crashing.reserve(EVERY_QUEUE, "crashed-worker", LEASE));

        Clock.travel(JUST_UNDER_LEASE);
        expect((await rescuing.reserve(EVERY_QUEUE, "rescuer", LEASE)).outcome).toBe("none");

        Clock.travel(Duration.ofMilliseconds(1));
        const reclaimed = reservationOf(await rescuing.reserve(EVERY_QUEUE, "rescuer", LEASE));

        expect(reclaimed.previousOwner).toBe("crashed-worker");
        expect(reclaimed.envelope.attempts).toBe(2);
        expect(reclaimed.lease).toEqual({ jobId: TestJobEnvelopes.idAt(1), workerId: "rescuer" });
        expect(await storedLeaseOf(TestJobEnvelopes.idAt(1))).toEqual({
            attempts: 2,
            reservedBy: "rescuer",
            // The attempt began at the reclaim, which is when its lease runs from.
            reservedAtMs: String(Clock.now().toEpochMilliseconds()),
            reservedUntilMs: String(Clock.now().plus(LEASE).toEpochMilliseconds()),
            waitMs: "0",
            hasStarted: false,
        });
    });

    liveTest("a job crashed on its last attempt is answered, at its reclaim, as one to fail unrun as attempts-used", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), maxAttempts: 2 }));

        expect(reservationOf(await store.driver.reserve(EVERY_QUEUE, "first", LEASE)).disposition).toEqual({ action: "run" });
        Clock.travel(LEASE);
        // The second attempt is the last, and it runs.
        expect(reservationOf(await store.driver.reserve(EVERY_QUEUE, "second", LEASE)).disposition).toEqual({ action: "run" });
        Clock.travel(LEASE);

        const pastLast = reservationOf(await store.driver.reserve(EVERY_QUEUE, "third", LEASE));

        expect(pastLast.envelope.attempts).toBe(3);
        expect(pastLast.previousOwner).toBe("second");
        expect(pastLast.disposition).toEqual({ action: "fail", reason: "attempts-used" });
    });

    liveTest("a row whose attempts already exceed max_attempts is answered as a crash on the last attempt, though no lease lapsed", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), maxAttempts: 3 }));
        await handEdit(TestJobEnvelopes.idAt(1), "attempts = 5");

        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect(reservation.previousOwner).toBe(null);
        expect(reservation.envelope.attempts).toBe(6);
        expect(reservation.disposition).toEqual({ action: "fail", reason: "attempts-used" });
    });

    liveTest("attempts count one past a maxAttempts at its cap, 2,147,483,646, and stay there on a later reclaim, never overflowing the integer column", async () =>
    {
        const store = requireStore();
        const cap = QueueValueDomain.MAXIMUM_ATTEMPTS;

        expect(cap + 1).toBe(INTEGER_COLUMN_MAXIMUM);

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), maxAttempts: cap, attempts: cap - 1 }));

        const lastAttempt = reservationOf(await store.driver.reserve(EVERY_QUEUE, "last", LEASE));

        expect(lastAttempt.envelope.attempts).toBe(cap);
        expect(lastAttempt.disposition).toEqual({ action: "run" });

        Clock.travel(LEASE);
        const crashedOnLast = reservationOf(await store.driver.reserve(EVERY_QUEUE, "after-crash", LEASE));

        expect(crashedOnLast.envelope.attempts).toBe(cap + 1);
        expect(crashedOnLast.disposition).toEqual({ action: "fail", reason: "attempts-used" });

        // The worker that should have failed it was lost too: the count holds at the column's limit.
        Clock.travel(LEASE);
        const crashedAgain = reservationOf(await store.driver.reserve(EVERY_QUEUE, "after-second-crash", LEASE));

        expect(crashedAgain.envelope.attempts).toBe(INTEGER_COLUMN_MAXIMUM);
        expect(crashedAgain.disposition).toEqual({ action: "fail", reason: "attempts-used" });
        expect((await storedLeaseOf(TestJobEnvelopes.idAt(1))).attempts).toBe(INTEGER_COLUMN_MAXIMUM);
    });
});

describe("Reservation — a reclaim under each onLeaseLost, and runOnce jobs", () =>
{
    liveTest("under LeaseLost.Retry a reclaimed job runs again, using an attempt", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), onLeaseLost: LeaseLost.Retry }));
        reservationOf(await store.driver.reserve(EVERY_QUEUE, "lost", LEASE));
        Clock.travel(LEASE);

        const reclaimed = reservationOf(await store.driver.reserve(EVERY_QUEUE, "rescuer", LEASE));

        expect(reclaimed.previousOwner).toBe("lost");
        expect(reclaimed.envelope.attempts).toBe(2);
        expect(reclaimed.disposition).toEqual({ action: "run" });
    });

    liveTest("under LeaseLost.Fail a reclaimed job is answered to fail unrun as lease-lost, and on its last attempt as attempts-used", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), onLeaseLost: LeaseLost.Fail, maxAttempts: 3 }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), onLeaseLost: LeaseLost.Fail, maxAttempts: 1 }));
        reservationOf(await store.driver.reserve(EVERY_QUEUE, "lost", LEASE));
        reservationOf(await store.driver.reserve(EVERY_QUEUE, "lost", LEASE));
        Clock.travel(LEASE);

        const withAttemptsLeft = reservationOf(await store.driver.reserve(EVERY_QUEUE, "rescuer", LEASE));
        const onItsLastAttempt = reservationOf(await store.driver.reserve(EVERY_QUEUE, "rescuer", LEASE));

        expect(withAttemptsLeft.envelope.id).toBe(TestJobEnvelopes.idAt(1));
        expect(withAttemptsLeft.disposition).toEqual({ action: "fail", reason: "lease-lost" });
        // Used attempts are judged first, whatever the job declares for a lost lease.
        expect(onItsLastAttempt.envelope.id).toBe(TestJobEnvelopes.idAt(2));
        expect(onItsLastAttempt.disposition).toEqual({ action: "fail", reason: "attempts-used" });
    });

    for (const [constantName, onLeaseLost] of [["Retry", LeaseLost.Retry], ["Fail", LeaseLost.Fail]] as const)
    {
        liveTest(`a runOnce job whose start was claimed is answered, at its reclaim, to fail unrun as run-once-started (LeaseLost.${constantName})`, async () =>
        {
            const store = requireStore();

            await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1, onLeaseLost: onLeaseLost }));
            const started = reservationOf(await store.driver.reserve(EVERY_QUEUE, "starter", LEASE));

            expect(started.hasStarted).toBe(false);
            expect(await store.driver.claimStart(started.lease)).toBe("claimed");
            expect((await storedLeaseOf(started.lease.jobId)).hasStarted).toBe(true);

            Clock.travel(LEASE);
            const reclaimed = reservationOf(await store.driver.reserve(EVERY_QUEUE, "rescuer", LEASE));

            expect(reclaimed.hasStarted).toBe(true);
            expect(reclaimed.disposition).toEqual({ action: "fail", reason: "run-once-started" });
        });
    }

    liveTest("a runOnce job that never started runs on each of its reclaims up to MAXIMUM_RUN_ONCE_RECLAIMS, its maxAttempts aside, and the next is run-once-reclaims-used", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1, onLeaseLost: LeaseLost.Retry }));

        const dispositions: string[] = [];

        for (let reservationNumber = 1; reservationNumber <= JobRowReader.MAXIMUM_RUN_ONCE_RECLAIMS + 2; reservationNumber += 1)
        {
            const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, `worker-${reservationNumber}`, LEASE));

            dispositions.push(reservation.disposition.action === "run" ? "run" : reservation.disposition.reason);
            Clock.travel(LEASE);
        }

        // The first reservation and its reclaims run; one reclaim more is failed.
        expect(dispositions).toEqual([
            ...Array.from({ length: JobRowReader.MAXIMUM_RUN_ONCE_RECLAIMS + 1 }, () => "run"),
            "run-once-reclaims-used",
        ]);
        expect(await storedLeaseOf(TestJobEnvelopes.idAt(1))).toMatchObject({
            attempts: JobRowReader.MAXIMUM_RUN_ONCE_RECLAIMS + 2,
            hasStarted: false,
        });
    });

    liveTest("claimStart() after a reclaim answers lease-lost to the worker that lost the job, and claimed to the one that holds it", async () =>
    {
        const store = requireStore();
        const [lost, rescuing] = workerDrivers(2) as [DatabaseQueueDriver, DatabaseQueueDriver];

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1, onLeaseLost: LeaseLost.Fail }));
        const lapsed = reservationOf(await lost.reserve(EVERY_QUEUE, "lost", LEASE));

        Clock.travel(LEASE);
        const reclaimed = reservationOf(await rescuing.reserve(EVERY_QUEUE, "rescuer", LEASE));

        expect(reclaimed.disposition).toEqual({ action: "run" });
        expect(await lost.claimStart(lapsed.lease)).toBe("lease-lost");
        expect((await storedLeaseOf(lapsed.lease.jobId)).hasStarted).toBe(false);
        expect(await rescuing.claimStart(reclaimed.lease)).toBe("claimed");
    });

    liveTest("claimStart() racing a reclaim of the same runOnce job: in every round exactly one of the two workers may run it", async () =>
    {
        const store = requireStore();
        const [lapsing, rescuing] = workerDrivers(2) as [DatabaseQueueDriver, DatabaseQueueDriver];

        for (let round = 0; round < 60; round += 1)
        {
            await store.empty();
            await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(round), runOnce: true, maxAttempts: 1, onLeaseLost: LeaseLost.Fail }));
            const lapsed = reservationOf(await lapsing.reserve(EVERY_QUEUE, "lapsing", LEASE));

            // The lease has just ended, but its holder has not yet claimed the start.
            Clock.travel(LEASE);

            const claimingTheStart = async (): Promise<StartClaim> => await lapsing.claimStart(lapsed.lease);
            const reclaimingTheJob = async (): Promise<ReservationResult> => await rescuing.reserve(EVERY_QUEUE, "rescuer", LEASE);
            let startClaim: StartClaim;
            let reclaim: ReservationResult;

            // Each statement is sent first in alternate rounds, so both orders are raced.
            if (round % 2 === 0)
            {
                [startClaim, reclaim] = await Promise.all([claimingTheStart(), reclaimingTheJob()]);
            }
            else
            {
                [reclaim, startClaim] = await Promise.all([reclaimingTheJob(), claimingTheStart()]);
            }

            const lapsingRuns = startClaim === "claimed";
            const rescuerRuns = reclaim.outcome === "reserved" && reclaim.reservation.disposition.action === "run";
            const interleaving = `${startClaim}/${reclaim.outcome === "reserved" ? reclaim.reservation.disposition.action : reclaim.outcome}`;

            expect([lapsingRuns, rescuerRuns].filter((runs) => runs)).toHaveLength(1);
            // The start claimed first, and the reclaim skipped the locked row or found
            // it started; or the reclaim first, and the start's fence refused it.
            expect(["claimed/none", "claimed/fail", "lease-lost/run"]).toContain(interleaving);

            if (reclaim.outcome === "reserved" && rescuerRuns === false)
            {
                expect(reclaim.reservation.disposition).toEqual({ action: "fail", reason: "run-once-started" });
            }
        }
    }, 30_000);
});

type RefusedRowEdit = {
    readonly label: string;
    readonly assignments: string;
    readonly parameters?: readonly DatabaseValue[];
    readonly refusedColumns: readonly string[];
};

/**
 * Rows the queue never writes, each of which the reservation statement must
 * still take, since the oldest row is what every worker picks next, and the
 * reader must then refuse. The columns are named in the order the reader
 * judges them.
 */
const REFUSED_ROW_EDITS: readonly RefusedRowEdit[] = [
    { label: "an available time of -infinity", assignments: "available_at = '-infinity'", refusedColumns: ["available_at"] },
    { label: "a created time of infinity", assignments: "created_at = 'infinity'", refusedColumns: ["created_at"] },
    { label: "a created time of -infinity", assignments: "created_at = '-infinity'", refusedColumns: ["created_at"] },
    {
        label: "a created time Postgres stores but past the latest Instant (the year 294276)",
        assignments: "created_at = '294276-12-31 23:59:59.999+00'",
        refusedColumns: ["created_at"],
    },
    { label: "attempts at the integer column's lowest value", assignments: `attempts = ${INTEGER_COLUMN_MINIMUM}`, refusedColumns: ["attempts"] },
    {
        label: "attempts and max_attempts both at the integer column's limit",
        assignments: `attempts = ${INTEGER_COLUMN_MAXIMUM}, max_attempts = ${INTEGER_COLUMN_MAXIMUM}`,
        refusedColumns: ["max_attempts"],
    },
    { label: "a max_attempts of zero", assignments: "max_attempts = 0", refusedColumns: ["max_attempts"] },
    { label: "a timeout of zero", assignments: "timeout_ms = 0", refusedColumns: ["timeout_ms"] },
    { label: "a negative timeout", assignments: "timeout_ms = -1", refusedColumns: ["timeout_ms"] },
    { label: "a wait past 2^53", assignments: "wait_ms = 9007199254740993", refusedColumns: ["wait_ms"] },
    { label: "a wait at the bigint column's limit", assignments: "wait_ms = 9223372036854775807", refusedColumns: ["wait_ms"] },
    { label: "a negative wait", assignments: "wait_ms = -1", refusedColumns: ["wait_ms"] },
    { label: "a JSON null backoff", assignments: "backoff = 'null'::jsonb", refusedColumns: ["backoff"] },
    { label: "a backoff with a negative wait", assignments: `backoff = '{"kind":"fixed","everyMs":-5}'::jsonb`, refusedColumns: ["backoff"] },
    { label: "a backoff of an unknown kind", assignments: `backoff = '{"kind":"linear","stepMs":5}'::jsonb`, refusedColumns: ["backoff"] },
    { label: "an empty queue name", assignments: "queue = ''", refusedColumns: ["queue"] },
    { label: "a queue name holding a zero-width space", assignments: "queue = $2", parameters: ["emails\u200B"], refusedColumns: ["queue"] },
    { label: "a kind the queue does not write", assignments: "kind = 'cron'", refusedColumns: ["kind"] },
    { label: "an empty class key", assignments: "job = ''", refusedColumns: ["job"] },
    { label: "an onLeaseLost spelt as its constant's name", assignments: "on_lease_lost = 'Retry'", refusedColumns: ["on_lease_lost"] },
    {
        label: "a kind, attempts and an available time all out of their domains",
        assignments: "kind = 'cron', attempts = -5, available_at = '-infinity'",
        refusedColumns: ["kind", "attempts", "available_at"],
    },
];

describe("Reservation — rows the queue never writes, which the reader refuses", () =>
{
    for (const edit of REFUSED_ROW_EDITS)
    {
        liveTest(`a row with ${edit.label} is taken with its lease and answered invalid, and the next job is still reached`, async () =>
        {
            const store = requireStore();
            const editedId = TestJobEnvelopes.idAt(1);
            const readyId = TestJobEnvelopes.idAt(2);

            // The edited row is the older, so it is the one every worker picks next.
            await store.driver.push(TestJobEnvelopes.of({ id: editedId, availableAt: RESERVATION_START.minus(Duration.ofMinutes(1)) }));
            await store.driver.push(TestJobEnvelopes.of({ id: readyId }));
            await handEdit(editedId, edit.assignments, edit.parameters ?? []);

            const invalid = invalidAnswerOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

            expect(invalid.lease).toEqual({ jobId: editedId, workerId: "worker" });
            expect(invalid.problem).toBe(`The row holds values outside their domains in: ${edit.refusedColumns.join(", ")}.`);
            expect((await storedLeaseOf(editedId)).reservedBy).toBe("worker");
            // The lease is real: its holder can renew it, and a stranger cannot.
            expect(await store.driver.renewLease(invalid.lease, LEASE)).toBe("settled");
            expect(await store.driver.renewLease({ jobId: editedId, workerId: "stranger" }, LEASE)).toBe("lease-lost");

            expect(reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE)).envelope.id).toBe(readyId);
        });
    }

    liveTest("an available time of -infinity is recorded as a wait of 0, since its wait has no finite length", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await handEdit(TestJobEnvelopes.idAt(1), "available_at = '-infinity'");

        invalidAnswerOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect((await storedLeaseOf(TestJobEnvelopes.idAt(1))).waitMs).toBe("0");
    });

    liveTest("a table full of refused rows never stops the queue: each is answered invalid again at its reclaim, and the ready job is reached every time", async () =>
    {
        const store = requireStore();
        const refusedEdits = ["available_at = '-infinity'", "created_at = 'infinity'", "wait_ms = 9007199254740993", "max_attempts = 0", "backoff = 'null'::jsonb", "kind = 'cron'"];
        const readyId = TestJobEnvelopes.idAt(refusedEdits.length);

        for (const [index, assignments] of refusedEdits.entries())
        {
            await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(index), availableAt: RESERVATION_START.minus(Duration.ofMinutes(10 - index)) }));
            await handEdit(TestJobEnvelopes.idAt(index), assignments);
        }

        await store.driver.push(TestJobEnvelopes.of({ id: readyId }));

        for (const workerId of ["first-worker", "rescuer"])
        {
            const outcomes: string[] = [];

            for (let index = 0; index <= refusedEdits.length; index += 1)
            {
                outcomes.push((await store.driver.reserve(EVERY_QUEUE, workerId, LEASE)).outcome);
            }

            expect(outcomes).toEqual([...refusedEdits.map(() => "invalid"), "reserved"]);
            expect((await store.driver.reserve(EVERY_QUEUE, workerId, LEASE)).outcome).toBe("none");

            // Every lease lapses, as if the worker holding them was lost.
            Clock.travel(LEASE);
        }
    });
});

describe("Reservation — rows the queue never writes, which the reader accepts", () =>
{
    liveTest("an available time before the common era is read exactly, and its wait counted from it", async () =>
    {
        const store = requireStore();
        const idesOfMarch = instantOfExtendedIso("-000043-03-15T12:00:00.000Z");

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await handEdit(TestJobEnvelopes.idAt(1), "available_at = '0044-03-15 12:00:00+00 BC'");

        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect(reservation.envelope.availableAt.equals(idesOfMarch)).toBe(true);
        expect(reservation.waitMs).toBe(RESERVATION_START.toEpochMilliseconds() - idesOfMarch.toEpochMilliseconds());
    });

    liveTest("the earliest time Postgres stores, 4713 BC, is taken, and its wait is still a safe integer", async () =>
    {
        const store = requireStore();
        const earliestPostgresTime = instantOfExtendedIso("-004712-01-01T00:00:00.000Z");

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await handEdit(TestJobEnvelopes.idAt(1), "available_at = '4713-01-01 00:00:00+00 BC'");

        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect(reservation.envelope.availableAt.equals(earliestPostgresTime)).toBe(true);
        expect(Number.isSafeInteger(reservation.waitMs)).toBe(true);
        expect(reservation.waitMs).toBe(RESERVATION_START.toEpochMilliseconds() - earliestPostgresTime.toEpochMilliseconds());
    });

    liveTest("a created time in a year past 9999 is read exactly", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await handEdit(TestJobEnvelopes.idAt(1), "created_at = '20000-06-01 00:00:00.123+00'");

        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect(reservation.envelope.createdAt.equals(instantOfExtendedIso("+020000-06-01T00:00:00.123Z"))).toBe(true);
    });

    liveTest("attempts at the integer column's limit, on a row whose limit is lower, are read as a crash on the last attempt", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await handEdit(TestJobEnvelopes.idAt(1), `attempts = ${INTEGER_COLUMN_MAXIMUM}`);

        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect(reservation.envelope.attempts).toBe(INTEGER_COLUMN_MAXIMUM);
        expect(reservation.disposition).toEqual({ action: "fail", reason: "attempts-used" });
    });

    for (const startedAt of ["infinity", "-infinity"])
    {
        liveTest(`a runOnce job whose start time is ${startedAt} has started, since only the start's presence is read`, async () =>
        {
            const store = requireStore();

            await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1 }));
            await handEdit(TestJobEnvelopes.idAt(1), `started_at = '${startedAt}'`);

            const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

            expect(reservation.hasStarted).toBe(true);
            expect(reservation.disposition).toEqual({ action: "fail", reason: "run-once-started" });
        });
    }

    liveTest("a lease that ended at -infinity has lapsed, and its holder is handed back as the previous owner", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await handEdit(TestJobEnvelopes.idAt(1), "reserved_by = 'ghost', reserved_at = '-infinity', reserved_until = '-infinity'");

        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect(reservation.previousOwner).toBe("ghost");
        expect(reservation.envelope.attempts).toBe(1);
    });

    liveTest("a lease that ends at infinity is never reclaimed, and the jobs behind it are still taken", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), availableAt: RESERVATION_START.minus(Duration.ofMinutes(1)) }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) }));
        await handEdit(TestJobEnvelopes.idAt(1), "reserved_by = 'forever', reserved_until = 'infinity'");

        expect(reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE)).envelope.id).toBe(TestJobEnvelopes.idAt(2));
        Clock.travel(Duration.ofDays(365_000));
        expect((await store.driver.reserve(EVERY_QUEUE, "worker", LEASE)).outcome).toBe("reserved");
        expect((await storedLeaseOf(TestJobEnvelopes.idAt(1))).reservedBy).toBe("forever");
    });

    liveTest("a payload with a planted __proto__ key is taken with the key stripped, and pollutes nothing", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await handEdit(TestJobEnvelopes.idAt(1), `payload = '{"label":"planted","__proto__":{"polluted":true}}'::jsonb`);

        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect(reservation.envelope.payload).toEqual({ label: "planted" });
        expect(Object.hasOwn(reservation.envelope.payload as object, "__proto__")).toBe(false);
        expect(Reflect.get({}, "polluted")).toBe(undefined);
    });

    liveTest("a payload nested 10,000 levels deep, which Postgres stores, is decoded within the reservation and taken", async () =>
    {
        const store = requireStore();
        const depth = 10_000;

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await handEdit(TestJobEnvelopes.idAt(1), "payload = $2::jsonb", [`${"{\"level\":".repeat(depth)}0${"}".repeat(depth)}`]);

        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));
        let level: unknown = reservation.envelope.payload;
        let levelsRead = 0;

        while (typeof level === "object" && level !== null)
        {
            level = Reflect.get(level, "level");
            levelsRead += 1;
        }

        expect(levelsRead).toBe(depth);
    });

    liveTest("a payload of SQL NULL, as a job queued with no payload is stored, is passed on as null", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), payload: null }));

        expect(reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE)).envelope.payload).toBe(null);
    });
});

describe("Reservation — the wait before a job's first worker", () =>
{
    liveTest("the wait is set at the first reservation as the time since the job came due, so a delay is not counted", async () =>
    {
        const store = requireStore();

        // Queued with a 30-second delay, and taken 45 seconds after it was queued.
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), availableAt: RESERVATION_START.plus(Duration.ofSeconds(30)) }));
        Clock.travel(Duration.ofSeconds(45));

        const reservation = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect(reservation.waitMs).toBe(15_000);
        // Stored as an int8, which the driver reads as its digits.
        expect((await storedLeaseOf(TestJobEnvelopes.idAt(1))).waitMs).toBe("15000");
    });

    liveTest("the wait is kept through a release and a reclaim, though the job waited again before each", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), availableAt: RESERVATION_START.minus(Duration.ofSeconds(7)) }));
        const first = reservationOf(await store.driver.reserve(EVERY_QUEUE, "first", LEASE));

        expect(first.waitMs).toBe(7_000);

        await store.driver.release(first.lease, { availableAt: Clock.now().plus(Duration.ofSeconds(10)), lastError: "retrying", countAttempt: true });
        Clock.travel(Duration.ofSeconds(25));
        const afterRelease = reservationOf(await store.driver.reserve(EVERY_QUEUE, "second", LEASE));

        Clock.travel(LEASE);
        const afterReclaim = reservationOf(await store.driver.reserve(EVERY_QUEUE, "third", LEASE));

        expect(afterRelease.waitMs).toBe(7_000);
        expect(afterReclaim.previousOwner).toBe("second");
        expect(afterReclaim.waitMs).toBe(7_000);
        expect((await storedLeaseOf(TestJobEnvelopes.idAt(1))).waitMs).toBe("7000");
    });

    liveTest("a wait past the integer range, from a queue left with no worker for 30 days, is stored and read whole, and the younger job behind it follows", async () =>
    {
        const store = requireStore();
        const thirtyDays = Duration.ofDays(30);

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), availableAt: RESERVATION_START.minus(thirtyDays) }));
        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) }));

        const oldest = reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE));

        expect(thirtyDays.toMilliseconds()).toBeGreaterThan(INTEGER_COLUMN_MAXIMUM);
        expect(oldest.waitMs).toBe(thirtyDays.toMilliseconds());
        expect((await storedLeaseOf(TestJobEnvelopes.idAt(1))).waitMs).toBe(String(thirtyDays.toMilliseconds()));
        expect(reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE)).envelope.id).toBe(TestJobEnvelopes.idAt(2));
    });

    liveTest("a wait already stored past the integer range is kept as it is at a later reservation", async () =>
    {
        const store = requireStore();

        await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await handEdit(TestJobEnvelopes.idAt(1), "wait_ms = 3000000000");

        expect(reservationOf(await store.driver.reserve(EVERY_QUEUE, "worker", LEASE)).waitMs).toBe(3_000_000_000);
    });
});
