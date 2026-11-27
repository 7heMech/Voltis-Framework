import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { JobFailureKind } from "@voltis/modules/Queue/Enums/JobFailureKind";
import type { LeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";
import { InMemoryQueueDriver } from "@voltis/modules/Testing/Internal/Queue/InMemoryQueueDriver";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * What the in-memory driver offers beside the driver contract, which
 * `QueueDriverContract` proves: reading back what the store holds,
 * counting and failing verbs, and rows a person could have broken. The
 * worker and scheduler suites lean on each of these, so a helper that
 * quietly answered wrongly would make their cases pass for the wrong
 * reason.
 */

const START = Instant.fromIso("2026-11-10T12:00:00.000Z");
const LEASE = Duration.ofSeconds(60);
const EVERY_QUEUE = { kind: "every-queue" } as const;

const FAILURE = {
    kind: JobFailureKind.OutcomeUnknown,
    errorClass: "JobWorkerLostError",
    errorMessage: "the worker was lost",
    errorStack: null,
    countAttempt: true,
} as const;

class StoreUnreachableError extends Error
{
    public static readonly displayName: string = "StoreUnreachableError";

    public constructor()
    {
        super("the store cannot be reached");
        this.name = "StoreUnreachableError";
    }
}

beforeEach(() =>
{
    Clock.bind(new FrozenClock(START));
});

afterEach(() =>
{
    Clock.bind(new SystemClock());
});

describe("InMemoryQueueDriver", () =>
{
    describe("reading back the store", () =>
    {
        test("jobs() lists every waiting and held job oldest first, with its reservation, start and wait", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) }));
            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), runOnce: true, maxAttempts: 1 }));
            Clock.travel(Duration.ofMilliseconds(400));

            const reservation = TestJobEnvelopes.reservationOf(await driver.reserve(EVERY_QUEUE, "worker-a", LEASE));

            await driver.claimStart(reservation.lease);

            const [held, waiting] = driver.jobs();

            expect(held?.envelope.id).toBe(TestJobEnvelopes.idAt(1));
            expect(held?.reservedBy).toBe("worker-a");
            expect(held?.reservedUntil?.equals(START.plus(Duration.ofMilliseconds(400)).plus(LEASE))).toBe(true);
            expect(held?.hasStarted).toBe(true);
            expect(held?.waitMs).toBe(400);
            expect(waiting?.envelope.id).toBe(TestJobEnvelopes.idAt(2));
            expect(waiting?.reservedBy).toBe(null);
            expect(waiting?.waitMs).toBe(null);
        });

        test("jobs() is a copy: a test that changes what it was handed changes nothing in the store", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

            const listed = driver.jobs() as unknown as Array<{ reservedBy: string | null }>;

            listed[0]!.reservedBy = "someone-else";
            listed.length = 0;

            expect(driver.jobs()).toHaveLength(1);
            expect(driver.jobs()[0]?.reservedBy).toBe(null);
        });

        test("a finished job is kept with its duration, its first wait and when it finished", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
            Clock.travel(Duration.ofSeconds(3));
            const reservation = TestJobEnvelopes.reservationOf(await driver.reserve(EVERY_QUEUE, "worker-a", LEASE));

            Clock.travel(Duration.ofSeconds(2));
            await driver.finish(reservation.lease, { durationMs: 1_999 });

            expect(driver.jobs()).toHaveLength(0);
            expect(driver.finishedJobs()).toHaveLength(1);
            expect(driver.finishedJobs()[0]?.envelope.attempts).toBe(1);
            expect(driver.finishedJobs()[0]?.durationMs).toBe(1_999);
            expect(driver.finishedJobs()[0]?.waitMs).toBe(3_000);
            expect(driver.finishedJobs()[0]?.finishedAt.equals(START.plus(Duration.ofSeconds(5)))).toBe(true);
        });

        test("with finished jobs not kept, a finished job leaves no record, as finishedJobs.enabled false does", async () =>
        {
            const driver = new InMemoryQueueDriver({ keepsFinishedJobs: false });

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
            const reservation = TestJobEnvelopes.reservationOf(await driver.reserve(EVERY_QUEUE, "worker-a", LEASE));

            expect(await driver.finish(reservation.lease, { durationMs: 5 })).toBe("settled");
            expect(driver.jobs()).toHaveLength(0);
            expect(driver.finishedJobs()).toHaveLength(0);
        });

        test("a failed job is kept with its failure record, its first wait and when it failed", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
            Clock.travel(Duration.ofMilliseconds(750));
            const reservation = TestJobEnvelopes.reservationOf(await driver.reserve(EVERY_QUEUE, "worker-a", LEASE));

            await driver.fail(reservation.lease, FAILURE);

            expect(driver.jobs()).toHaveLength(0);
            expect(driver.failedJobs()).toEqual([
                {
                    envelope: reservation.envelope,
                    failure: FAILURE,
                    waitMs: 750,
                    failedAt: START.plus(Duration.ofMilliseconds(750)),
                },
            ]);
        });

        test("a failure with countAttempt false is kept with one fewer attempt than its reservation counted, as the database driver records it", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), attempts: 1 }));
            const reservation = TestJobEnvelopes.reservationOf(await driver.reserve(EVERY_QUEUE, "worker-a", LEASE));

            await driver.fail(reservation.lease, { ...FAILURE, countAttempt: false });

            expect(reservation.envelope.attempts).toBe(2);
            expect(driver.failedJobs().map((failedJob) => failedJob.envelope.attempts)).toEqual([1]);
        });

        test("a dropped job leaves no record in either history", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
            const reservation = TestJobEnvelopes.reservationOf(await driver.reserve(EVERY_QUEUE, "worker-a", LEASE));

            await driver.drop(reservation.lease);

            expect(driver.jobs()).toHaveLength(0);
            expect(driver.finishedJobs()).toHaveLength(0);
            expect(driver.failedJobs()).toHaveLength(0);
        });

        test("lastRunDueAt() answers null for an entry with no record, and the latest run claimed for one with a record", async () =>
        {
            const driver = new InMemoryQueueDriver();
            const claim = TestJobEnvelopes.scheduledRunClaim({ taskKey: "entry", dueAt: START });

            expect(driver.lastRunDueAt("entry")).toBe(null);

            await driver.beginSchedule(claim);
            expect(driver.lastRunDueAt("entry")?.equals(START)).toBe(true);

            const later = START.plus(Duration.ofHours(1));

            await driver.pushForScheduledRun({ ...claim, dueAt: later }, TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
            expect(driver.lastRunDueAt("entry")?.equals(later)).toBe(true);
            expect(driver.lastRunDueAt("another-entry")).toBe(null);
        });
    });

    describe("counting and failing verbs", () =>
    {
        test("callsOf() counts each verb's calls, failed calls included", async () =>
        {
            const driver = new InMemoryQueueDriver();

            expect(driver.callsOf("reserve")).toBe(0);

            await driver.reserve(EVERY_QUEUE, "worker-a", LEASE);
            await driver.reserve(EVERY_QUEUE, "worker-a", LEASE);
            driver.failNext("reserve", new StoreUnreachableError());
            await expect(driver.reserve(EVERY_QUEUE, "worker-a", LEASE)).rejects.toThrow(StoreUnreachableError);

            expect(driver.callsOf("reserve")).toBe(3);
            expect(driver.callsOf("push")).toBe(0);
        });

        test("failNext() fails the given number of calls before they change anything, then the verb works again", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
            const reservation = TestJobEnvelopes.reservationOf(await driver.reserve(EVERY_QUEUE, "worker-a", LEASE));

            driver.failNext("finish", new StoreUnreachableError(), 2);

            await expect(driver.finish(reservation.lease, { durationMs: 1 })).rejects.toThrow("the store cannot be reached");
            await expect(driver.finish(reservation.lease, { durationMs: 1 })).rejects.toThrow("the store cannot be reached");

            // Still held: the failed calls moved nothing.
            expect(driver.jobs()[0]?.reservedBy).toBe("worker-a");
            expect(driver.finishedJobs()).toHaveLength(0);
            expect(await driver.finish(reservation.lease, { durationMs: 1 })).toBe("settled");
        });

        test("failNext() fails only the verb it names", async () =>
        {
            const driver = new InMemoryQueueDriver();

            driver.failNext("release", new StoreUnreachableError());
            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

            expect((await driver.reserve(EVERY_QUEUE, "worker-a", LEASE)).outcome).toBe("reserved");
        });

        test("failNext() with Infinity keeps failing, as an outage does, until stopFailing()", async () =>
        {
            const driver = new InMemoryQueueDriver();

            driver.failNext("push", new StoreUnreachableError(), Infinity);

            for (let attempt = 0; attempt < 25; attempt += 1)
            {
                await expect(driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(attempt) }))).rejects.toThrow(StoreUnreachableError);
            }

            driver.stopFailing("push");
            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(99) }));

            expect(driver.jobs().map((job) => job.envelope.id)).toEqual([TestJobEnvelopes.idAt(99)]);
        });

        test("setReadinessFailure() makes requireReady() throw that error, and null makes it pass again", async () =>
        {
            const driver = new InMemoryQueueDriver();
            const failure = new StoreUnreachableError();

            await driver.requireReady();

            driver.setReadinessFailure(failure);
            await expect(driver.requireReady()).rejects.toBe(failure);

            driver.setReadinessFailure(null);
            await driver.requireReady();

            expect(driver.callsOf("requireReady")).toBe(3);
        });
    });

    describe("rows a person broke by hand", () =>
    {
        test("a job marked invalid answers invalid at its next reservation, held, with the problem named", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
            driver.markInvalid(TestJobEnvelopes.idAt(1), "backoff");

            const result = await driver.reserve(EVERY_QUEUE, "worker-a", LEASE);

            expect(result).toEqual({
                outcome: "invalid",
                lease: { jobId: TestJobEnvelopes.idAt(1), workerId: "worker-a" },
                problem: "backoff",
            });

            // Held through its lease, so the worker can fail it to the history.
            expect((await driver.reserve(EVERY_QUEUE, "worker-b", LEASE)).outcome).toBe("none");
            expect(await driver.fail({ jobId: TestJobEnvelopes.idAt(1), workerId: "worker-a" }, FAILURE)).toBe("settled");
        });

        test("marking a job the store does not hold throws, so a test's typo is never a silent no-op", () =>
        {
            const driver = new InMemoryQueueDriver();

            expect(() => driver.markInvalid(TestJobEnvelopes.idAt(1), "backoff")).toThrow("holds no job");
        });
    });

    describe("what a store would refuse", () =>
    {
        test("a second push of the same id is refused, as the database driver's primary key refuses it", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

            await expect(driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }))).rejects.toThrow("already holds a job");
            expect(driver.jobs()).toHaveLength(1);
        });

        test("a scheduled run whose job reuses a stored id is refused the same way", async () =>
        {
            const driver = new InMemoryQueueDriver();

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

            await expect(driver.pushForScheduledRun(
                TestJobEnvelopes.scheduledRunClaim({ taskKey: "entry", dueAt: START }),
                TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) })
            )).rejects.toThrow("already holds a job");
        });
    });

    describe("the options", () =>
    {
        test("joins no transaction unless given a connection", () =>
        {
            expect(new InMemoryQueueDriver().transactionConnection).toBe(null);
            expect(new InMemoryQueueDriver({ transactionConnection: "primary" }).transactionConnection).toBe("primary");
        });

        test("leaseRenewalPlan() throws without a plan to give, and answers the given plan for the worker named", () =>
        {
            const plan = { driver: "in-memory-test" } as unknown as LeaseRenewalPlan;
            const askedFor: string[] = [];
            const withPlan = new InMemoryQueueDriver({
                leaseRenewalPlan: function(workerId: string): LeaseRenewalPlan
                {
                    askedFor.push(workerId);

                    return plan;
                },
            });

            expect(() => new InMemoryQueueDriver().leaseRenewalPlan("worker-a")).toThrow("has no lease renewal plan");
            expect(withPlan.leaseRenewalPlan("worker-a")).toBe(plan);
            expect(askedFor).toEqual(["worker-a"]);
        });
    });
});
