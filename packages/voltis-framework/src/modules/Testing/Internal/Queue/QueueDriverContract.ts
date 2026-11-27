import { describe, expect } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { JobFailureKind } from "@voltis/modules/Queue/Enums/JobFailureKind";
import type { WorkableQueueDriver } from "@voltis/modules/Queue/Drivers/QueueDriver";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { ContractTestFunction } from "@voltis/modules/Testing/Internal/Database/DriverConnectionContract";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

export type QueueDriverContractContext = {
    /** Names the driver under contract in the describe block. */
    readonly describeLabel: string;

    readonly test: ContractTestFunction;

    /**
     * A driver over an empty store, its tables ready, for one case. A
     * runner over a database empties the store here, and releases what its
     * suite opened (its connection pool) in its own `afterAll`, so the
     * contract has nothing to close after a case.
     */
    openDriver(): Promise<WorkableQueueDriver>;
};

/** The time every case starts at, frozen, so leases and waits are exact. */
const CONTRACT_START = Instant.fromIso("2026-11-10T12:00:00.000Z");

const LEASE = Duration.ofSeconds(60);

function strangerOf(lease: JobLease): JobLease
{
    return { jobId: lease.jobId, workerId: `${lease.workerId}-stranger` };
}

const FAILURE = {
    kind: JobFailureKind.Failed,
    errorClass: "ContractFailure",
    errorMessage: "the contract job failed",
    errorStack: null,
    countAttempt: true,
} as const;

/**
 * The contract every `WorkableQueueDriver` keeps, as cases run against a
 * driver factory: the in-memory driver in the unit tier, the database driver
 * in the live tier. It holds no SQL and reads no table, so it proves the
 * contract is the driver interface's alone. Each case freezes the framework
 * clock, since every driver reads its time there, moves it with
 * `Clock.travel()`, and restores it after.
 */
export function runQueueDriverContract(context: QueueDriverContractContext): void
{
    const contractCase = (label: string, runCase: (driver: WorkableQueueDriver) => Promise<void>): void =>
    {
        context.test(label, async () =>
        {
            // The clocks are bound by class, not through Clock.freeze() and
            // Clock.restore(), so the imports Clock.travel() relies on are
            // this file's own.
            Clock.bind(new FrozenClock(CONTRACT_START));

            try
            {
                await runCase(await context.openDriver());
            }
            finally
            {
                Clock.bind(new SystemClock());
            }
        });
    };

    describe(`QueueDriverContract — ${context.describeLabel}`, () =>
    {
        describe("reserving", () =>
        {
            contractCase("a pushed job is reserved once, its attempt counted, with nothing from an earlier worker", async (driver) =>
            {
                const envelope = TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), payload: { order: 7, tags: ["a", "b"] }, timeoutMs: 5_000 });

                await driver.push(envelope);
                Clock.travel(Duration.ofMilliseconds(1_500));

                const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                expect(reservation.lease).toEqual({ jobId: envelope.id, workerId: "worker-a" });
                expect(reservation.envelope.attempts).toBe(1);
                expect(reservation.envelope.payload).toEqual({ order: 7, tags: ["a", "b"] });
                expect(reservation.envelope.timeoutMs).toBe(5_000);
                expect(reservation.envelope.backoff).toEqual({ kind: "fixed", everyMs: 1_000 });
                expect(reservation.previousOwner).toBe(null);
                expect(reservation.waitMs).toBe(1_500);
                expect(reservation.lastError).toBe(null);
                expect(reservation.hasStarted).toBe(false);
                expect(reservation.disposition).toEqual({ action: "run" });
                expect((await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).outcome).toBe("none");
            });

            contractCase("an empty store, and a job not yet available, answer none until its time comes", async (driver) =>
            {
                expect((await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE)).outcome).toBe("none");

                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), availableAt: CONTRACT_START.plus(Duration.ofSeconds(30)) }));

                expect((await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE)).outcome).toBe("none");

                Clock.travel(Duration.ofSeconds(30));
                const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                // A delay is not waiting: the wait runs from the time it was available.
                expect(reservation.waitMs).toBe(0);
            });

            contractCase("the oldest ready job goes first, by its available time and then by its id", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(3), availableAt: CONTRACT_START.minus(Duration.ofSeconds(1)) }));
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), availableAt: CONTRACT_START.minus(Duration.ofSeconds(5)) }));
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), availableAt: CONTRACT_START.minus(Duration.ofSeconds(1)) }));

                const order: string[] = [];

                for (let index = 0; index < 3; index += 1)
                {
                    order.push(TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE)).envelope.id);
                }

                expect(order).toEqual([TestJobEnvelopes.idAt(2), TestJobEnvelopes.idAt(1), TestJobEnvelopes.idAt(3)]);
            });

            contractCase("named queues are served in the order given, and every queue by age alone", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: "low", availableAt: CONTRACT_START.minus(Duration.ofSeconds(9)) }));
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "high" }));
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(3), queue: "other", availableAt: CONTRACT_START.minus(Duration.ofSeconds(20)) }));

                const named = { kind: "named", queues: ["high", "low"] } as const;

                expect(TestJobEnvelopes.reservationOf(await driver.reserve(named, "worker-a", LEASE)).envelope.queue).toBe("high");
                expect(TestJobEnvelopes.reservationOf(await driver.reserve(named, "worker-a", LEASE)).envelope.queue).toBe("low");
                expect((await driver.reserve(named, "worker-a", LEASE)).outcome).toBe("none");
                expect(TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).envelope.queue).toBe("other");
            });

            contractCase("a held job is not reserved again while its lease runs, and is reclaimed once it lapses", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
                Clock.travel(Duration.ofMilliseconds(250));
                const first = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                Clock.travel(Duration.ofSeconds(59));
                expect((await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).outcome).toBe("none");

                Clock.travel(Duration.ofSeconds(1));
                const reclaimed = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE));

                expect(reclaimed.previousOwner).toBe("worker-a");
                expect(reclaimed.envelope.attempts).toBe(2);
                // The wait is the first pickup's, the same on every attempt.
                expect(reclaimed.waitMs).toBe(first.waitMs);
                expect(reclaimed.disposition).toEqual({ action: "run" });
            });

            contractCase("a renewed lease outlives the one it replaced", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
                const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                Clock.travel(Duration.ofSeconds(50));
                expect(await driver.renewLease(reservation.lease, LEASE)).toBe("settled");

                Clock.travel(Duration.ofSeconds(50));
                expect((await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).outcome).toBe("none");
            });
        });

        describe("the dispositions of a reclaimed job", () =>
        {
            contractCase("a job reclaimed after its last attempt is failed unrun as attempts-used", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), maxAttempts: 1 }));
                TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));
                Clock.travel(LEASE);

                const reclaimed = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE));

                expect(reclaimed.envelope.attempts).toBe(2);
                expect(reclaimed.disposition).toEqual({ action: "fail", reason: "attempts-used" });
            });

            contractCase("a LeaseLost.Fail job runs when first reserved and after a release, and is failed unrun as lease-lost only when reclaimed", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), onLeaseLost: LeaseLost.Fail }));

                const first = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                expect(first.disposition).toEqual({ action: "run" });

                // A release is no loss: the next worker finds no owner, and runs it.
                await driver.release(first.lease, { availableAt: Clock.now(), lastError: "retrying", countAttempt: true });

                const afterRelease = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE));

                expect(afterRelease.disposition).toEqual({ action: "run" });

                Clock.travel(LEASE);

                const reclaimed = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-c", LEASE));

                expect(reclaimed.previousOwner).toBe("worker-b");
                expect(reclaimed.disposition).toEqual({ action: "fail", reason: "lease-lost" });
            });

            contractCase("a runOnce job claims its one start, and reclaimed after it is failed unrun as run-once-started", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1, onLeaseLost: LeaseLost.Fail }));
                const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                expect(await driver.claimStart(reservation.lease)).toBe("claimed");
                expect(await driver.claimStart(reservation.lease)).toBe("lease-lost");

                Clock.travel(LEASE);
                const reclaimed = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE));

                expect(reclaimed.hasStarted).toBe(true);
                expect(reclaimed.disposition).toEqual({ action: "fail", reason: "run-once-started" });
            });

            contractCase("a runOnce job that never started runs again, until its reclaims are used", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1, onLeaseLost: LeaseLost.Fail }));

                const dispositions: string[] = [];

                for (let reservationNumber = 1; reservationNumber <= 7; reservationNumber += 1)
                {
                    const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, `worker-${reservationNumber}`, LEASE));

                    dispositions.push(reservation.disposition.action === "run" ? "run" : reservation.disposition.reason);
                    Clock.travel(LEASE);
                }

                // Five reclaims after the first reservation still run; the sixth is failed.
                expect(dispositions).toEqual(["run", "run", "run", "run", "run", "run", "run-once-reclaims-used"]);
            });
        });

        describe("fencing: nothing is changed through a lease that does not hold the job", () =>
        {
            contractCase("every verb answers lease-lost for a stranger, and the job stays held as it was", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1, onLeaseLost: LeaseLost.Fail }));
                const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));
                const stranger = strangerOf(reservation.lease);

                expect(await driver.claimStart(stranger)).toBe("lease-lost");
                expect(await driver.renewLease(stranger, LEASE)).toBe("lease-lost");
                expect(await driver.finish(stranger, { durationMs: 1 })).toBe("lease-lost");
                expect(await driver.release(stranger, { availableAt: Clock.now(), lastError: null, countAttempt: true })).toBe("lease-lost");
                expect(await driver.fail(stranger, FAILURE)).toBe("lease-lost");
                expect(await driver.drop(stranger)).toBe("lease-lost");

                // Still held by its own lease, and not yet started.
                expect(await driver.claimStart(reservation.lease)).toBe("claimed");
            });

            contractCase("a lease that has lapsed, though no other worker has reclaimed the job, can neither be renewed nor claim its start, and the job stays free to reclaim", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1, onLeaseLost: LeaseLost.Fail }));
                const lapsed = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                // At its expiry the lease has lapsed, as reservation counts it.
                Clock.travel(LEASE);

                expect(await driver.claimStart(lapsed.lease)).toBe("lease-lost");
                expect(await driver.renewLease(lapsed.lease, LEASE)).toBe("lease-lost");

                const reclaimed = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE));

                // The lapsed claim recorded no start, so the reclaim runs the job.
                expect(reclaimed.previousOwner).toBe("worker-a");
                expect(reclaimed.hasStarted).toBe(false);
                expect(reclaimed.disposition).toEqual({ action: "run" });
            });

            contractCase("a lease one millisecond short of its expiry is still live: it renews, and claims its start", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1, onLeaseLost: LeaseLost.Fail }));
                const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                Clock.travel(Duration.ofMilliseconds(LEASE.toMilliseconds() - 1));
                expect(await driver.claimStart(reservation.lease)).toBe("claimed");
                expect(await driver.renewLease(reservation.lease, LEASE)).toBe("settled");

                // Renewed from that moment, the lease outlives its first expiry.
                Clock.travel(Duration.ofSeconds(1));
                expect((await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).outcome).toBe("none");
            });

            contractCase("a job whose lease lapsed, while no other worker has reclaimed it, can still be settled by its worker", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
                const lapsed = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                Clock.travel(LEASE.plus(Duration.ofSeconds(5)));

                // Recording an outcome nobody else has started on spares the
                // job a run it does not need.
                expect(await driver.finish(lapsed.lease, { durationMs: 1 })).toBe("settled");
                expect((await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).outcome).toBe("none");
            });

            contractCase("a lease that lapsed and was reclaimed changes nothing", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
                const lapsed = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                Clock.travel(LEASE);
                const reclaimed = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE));

                expect(await driver.renewLease(lapsed.lease, LEASE)).toBe("lease-lost");
                expect(await driver.finish(lapsed.lease, { durationMs: 1 })).toBe("lease-lost");
                expect(await driver.finish(reclaimed.lease, { durationMs: 1 })).toBe("settled");
            });
        });

        describe("settling", () =>
        {
            contractCase("a finished job is off the queue, and its lease changes nothing more", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
                const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                expect(await driver.finish(reservation.lease, { durationMs: 12 })).toBe("settled");
                expect(await driver.finish(reservation.lease, { durationMs: 12 })).toBe("lease-lost");

                Clock.travel(LEASE);
                expect((await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).outcome).toBe("none");
            });

            contractCase("a failed job is off the queue, and its lease changes nothing more", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
                const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                expect(await driver.fail(reservation.lease, FAILURE)).toBe("settled");
                expect(await driver.fail(reservation.lease, FAILURE)).toBe("lease-lost");

                Clock.travel(LEASE);
                expect((await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).outcome).toBe("none");
            });

            contractCase("a dropped job is off the queue, and its lease changes nothing more", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
                const reservation = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                expect(await driver.drop(reservation.lease)).toBe("settled");
                expect(await driver.drop(reservation.lease)).toBe("lease-lost");

                Clock.travel(LEASE);
                expect((await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).outcome).toBe("none");
            });

            contractCase("a release puts the job back from its time, carrying its error to the next attempt", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
                const first = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                expect(await driver.release(first.lease, {
                    availableAt: CONTRACT_START.plus(Duration.ofSeconds(10)),
                    lastError: "the first attempt failed",
                    countAttempt: true,
                })).toBe("settled");

                expect((await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE)).outcome).toBe("none");

                Clock.travel(Duration.ofSeconds(10));
                const second = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE));

                expect(second.envelope.attempts).toBe(2);
                expect(second.lastError).toBe("the first attempt failed");
                expect(second.previousOwner).toBe(null);
                expect(second.waitMs).toBe(first.waitMs);
            });

            contractCase("a release that does not count the attempt gives it back", async (driver) =>
            {
                await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), maxAttempts: 1 }));
                const first = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                await driver.release(first.lease, { availableAt: Clock.now(), lastError: null, countAttempt: false });

                const second = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-b", LEASE));

                expect(second.envelope.attempts).toBe(1);
                expect(second.disposition).toEqual({ action: "run" });
            });
        });

        describe("schedule runs", () =>
        {
            const claimFor = (dueAt: Instant) => TestJobEnvelopes.scheduledRunClaim({ taskKey: "contract-task", dueAt: dueAt });

            contractCase("an entry's record is begun once, and the run it names is never queued", async (driver) =>
            {
                expect(await driver.beginSchedule(claimFor(CONTRACT_START))).toBe("begun");
                expect(await driver.beginSchedule(claimFor(CONTRACT_START.plus(Duration.ofHours(1))))).toBe("already-known");
                expect(await driver.pushForScheduledRun(claimFor(CONTRACT_START), TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }))).toBe("already-queued");
                expect((await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE)).outcome).toBe("none");
            });

            contractCase("only a run later than the last one queued is claimed, and a claimed run has its job", async (driver) =>
            {
                const firstRun = CONTRACT_START.minus(Duration.ofMinutes(5));

                expect(await driver.pushForScheduledRun(claimFor(firstRun), TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }))).toBe("queued");
                expect(await driver.pushForScheduledRun(claimFor(firstRun), TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) }))).toBe("already-queued");
                expect(await driver.pushForScheduledRun(claimFor(firstRun.minus(Duration.ofMinutes(5))), TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(3) })))
                    .toBe("already-queued");
                expect(await driver.pushForScheduledRun(claimFor(CONTRACT_START), TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(4) }))).toBe("queued");

                const queuedIds: string[] = [];

                for (let index = 0; index < 3; index += 1)
                {
                    const result = await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE);

                    if (result.outcome === "reserved")
                    {
                        queuedIds.push(result.reservation.envelope.id);
                    }
                }

                expect(queuedIds.sort()).toEqual([TestJobEnvelopes.idAt(1), TestJobEnvelopes.idAt(4)]);
            });

            contractCase("a record naming a run due after the claim's staleRecordAfter is stale: the claim replaces it, queues its job and says so", async (driver) =>
            {
                // A worker whose clock ran a day fast recorded tomorrow's run.
                expect(await driver.beginSchedule(claimFor(CONTRACT_START.plus(Duration.ofDays(1))))).toBe("begun");

                expect(await driver.pushForScheduledRun(claimFor(CONTRACT_START), TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) })))
                    .toBe("queued-over-later-record");
                // The record now names the run claimed, so the same run is not queued again.
                expect(await driver.pushForScheduledRun(claimFor(CONTRACT_START), TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) })))
                    .toBe("already-queued");

                const reserved = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE));

                expect(reserved.envelope.id).toBe(TestJobEnvelopes.idAt(1));
                expect((await driver.reserve({ kind: "every-queue" }, "worker-a", LEASE)).outcome).toBe("none");
            });

            contractCase("a record naming a run due at the claim's staleRecordAfter, or before it, still holds", async (driver) =>
            {
                const staleRecordAfter = CONTRACT_START.plus(Duration.ofMinutes(5));
                const claimWithin = { ...claimFor(CONTRACT_START), staleRecordAfter: staleRecordAfter };

                expect(await driver.beginSchedule({ ...claimWithin, dueAt: staleRecordAfter })).toBe("begun");
                expect(await driver.pushForScheduledRun(claimWithin, TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }))).toBe("already-queued");

                // One millisecond earlier than the record, the margin passes it.
                expect(await driver.pushForScheduledRun(
                    { ...claimWithin, staleRecordAfter: staleRecordAfter.minus(Duration.ofMilliseconds(1)) },
                    TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) })
                )).toBe("queued-over-later-record");
            });
        });
    });
}
