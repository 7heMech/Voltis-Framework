import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { QueueOptionInvalidError } from "@voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { JobEnvelopeFactory } from "@voltis/modules/Queue/Internal/JobEnvelopeFactory";
import { JobOptionResolver } from "@voltis/modules/Queue/Internal/JobOptionResolver";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueableWork } from "@voltis/modules/Queue/Types/QueueableWork";
import type { ResolvedJobOptions } from "@voltis/modules/Queue/Types/ResolvedJobOptions";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `JobEnvelopeFactory` makes the envelope a driver stores or runs from
 * work the queue has already checked. Every envelope is a queueing of
 * its own — a new id, its times read from the framework clock as it is
 * made — so one checked piece of work, such as a schedule entry checked
 * at boot, can be queued many times. Its delay is judged again against
 * the latest storable time at each envelope, since a run queued long
 * after the check may have come to end past it.
 */

const CHECKED_AT = Instant.fromIso("2026-11-11T09:00:00Z");

const LATEST_MS = QueueValueDomain.MAXIMUM_EPOCH_MS;

/** A UUID of version 7 in its canonical lowercase form, with the RFC 9562 variant. */
const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const RESOLVED_OPTIONS: ResolvedJobOptions = {
    connection: "database",
    queue: "reports",
    delayMs: 0,
    maxAttempts: 5,
    timeoutMs: 120_000,
    backoff: { kind: "exponential", fromMs: 1_000, upToMs: 60_000 },
    onLeaseLost: LeaseLost.Fail,
    runOnce: false,
};

function checkedWork(options: Partial<ResolvedJobOptions> = {}, kind: QueueableWork["kind"] = "job"): QueueableWork
{
    return {
        kind: kind,
        classKey: "modules/Orders/Application/Jobs/SendReceiptJob.ts#SendReceiptJob",
        className: "SendReceiptJob",
        encodedPayload: { orderId: "order-42", lines: [1, 2, 3] },
        options: { ...RESOLVED_OPTIONS, ...options },
    };
}

function freezeClockAt(instant: Instant): void
{
    Clock.bind(new FrozenClock(instant));
}

beforeEach(() =>
{
    freezeClockAt(CHECKED_AT);
});

afterEach(() =>
{
    Clock.bind(new SystemClock());
});

describe("what an envelope carries", () =>
{
    test("the work's class key, kind, data and every resolved option, with no attempts used", () =>
    {
        const work = checkedWork();
        const envelope = JobEnvelopeFactory.envelopeFor(work);

        expect(envelope).toEqual({
            id: envelope.id,
            queue: "reports",
            kind: "job",
            job: "modules/Orders/Application/Jobs/SendReceiptJob.ts#SendReceiptJob",
            payload: { orderId: "order-42", lines: [1, 2, 3] },
            attempts: 0,
            maxAttempts: 5,
            timeoutMs: 120_000,
            backoff: { kind: "exponential", fromMs: 1_000, upToMs: 60_000 },
            onLeaseLost: LeaseLost.Fail,
            runOnce: false,
            availableAt: CHECKED_AT,
            createdAt: CHECKED_AT,
        });
    });

    test("a queued listener's envelope and a framework job's keep their kind, so a worker knows how to run each", () =>
    {
        expect(JobEnvelopeFactory.envelopeFor(checkedWork({}, "listener")).kind).toBe("listener");
        expect(JobEnvelopeFactory.envelopeFor(checkedWork({ queue: "voltis" }, "framework"))).toMatchObject({ kind: "framework", queue: "voltis" });
    });

    test("no limit stays no limit, and runOnce is carried", () =>
    {
        const envelope = JobEnvelopeFactory.envelopeFor(checkedWork({ timeoutMs: null, runOnce: true, maxAttempts: 1 }));

        expect(envelope.timeoutMs).toBeNull();
        expect(envelope.runOnce).toBe(true);
    });
});

describe("each envelope is a queueing of its own", () =>
{
    test("its id is a UUIDv7", () =>
    {
        expect(JobEnvelopeFactory.envelopeFor(checkedWork()).id).toMatch(UUID_V7_PATTERN);
    });

    test("one checked piece of work queued many times gets a new id every time", () =>
    {
        const work = checkedWork();
        const ids = Array.from({ length: 200 }, () => JobEnvelopeFactory.envelopeFor(work).id);

        expect(new Set(ids).size).toBe(200);
    });

    test("its times are the framework clock's now, never the system clock's", () =>
    {
        const longAgo = Instant.fromIso("2001-02-03T04:05:06.789Z");

        freezeClockAt(longAgo);

        const envelope = JobEnvelopeFactory.envelopeFor(checkedWork());

        expect(envelope.createdAt.toEpochMilliseconds()).toBe(longAgo.toEpochMilliseconds());
        expect(envelope.availableAt.toEpochMilliseconds()).toBe(longAgo.toEpochMilliseconds());
    });

    test("its times are read as it is made, so the same work queued later is created later", () =>
    {
        const work = checkedWork({ delayMs: 30_000 });
        const first = JobEnvelopeFactory.envelopeFor(work);

        freezeClockAt(CHECKED_AT.plus(Duration.ofHours(6)));

        const second = JobEnvelopeFactory.envelopeFor(work);

        expect(first.createdAt.toEpochMilliseconds()).toBe(CHECKED_AT.toEpochMilliseconds());
        expect(second.createdAt.toEpochMilliseconds()).toBe(CHECKED_AT.toEpochMilliseconds() + 6 * 60 * 60 * 1000);
        expect(second.availableAt.toEpochMilliseconds()).toBe(second.createdAt.toEpochMilliseconds() + 30_000);
    });

    test("it is available its delay after it was created, and at once with no delay", () =>
    {
        const delayed = JobEnvelopeFactory.envelopeFor(checkedWork({ delayMs: 90_000 }));
        const immediate = JobEnvelopeFactory.envelopeFor(checkedWork({ delayMs: 0 }));

        expect(delayed.availableAt.toEpochMilliseconds() - delayed.createdAt.toEpochMilliseconds()).toBe(90_000);
        expect(immediate.availableAt.toEpochMilliseconds()).toBe(immediate.createdAt.toEpochMilliseconds());
    });

    test("an envelope is plain data, so a driver never sees a class: its payload is the work's encoded data", () =>
    {
        const work = checkedWork();
        const envelope = JobEnvelopeFactory.envelopeFor(work);

        expect(envelope.payload).toBe(work.encodedPayload);
        expect(typeof envelope.job).toBe("string");
    });
});

describe("the delay is judged again at each envelope", () =>
{
    test("a delay ending exactly at the latest storable time is made into an envelope available then", () =>
    {
        const delayMs = LATEST_MS - CHECKED_AT.toEpochMilliseconds();
        const envelope = JobEnvelopeFactory.envelopeFor(checkedWork({ delayMs: delayMs }));

        expect(envelope.availableAt.toEpochMilliseconds()).toBe(Instant.LATEST.toEpochMilliseconds());
    });

    test("Regression: a scheduled run queued long after its entry was checked was stored past the range; it is refused as 'delay' now", () =>
    {
        // Checked at boot with a delay that then ended exactly at the
        // edge; queued a millisecond later, it would end past it.
        const work = checkedWork({ delayMs: LATEST_MS - CHECKED_AT.toEpochMilliseconds() });

        freezeClockAt(CHECKED_AT.plus(Duration.ofMilliseconds(1)));

        const refusal = FailureCapture.thrown(() => JobEnvelopeFactory.envelopeFor(work), QueueOptionInvalidError);

        expect(refusal.message).toBe(`Job 'SendReceiptJob' cannot be queued: its 'delay' option ${JobOptionResolver.DELAY_PAST_STORABLE_TIME}`);
        expect(refusal.className).toBe("SendReceiptJob");
        expect(refusal.kind).toBe("job");
        expect(refusal.option).toBe("delay");
    });

    test("a queued listener's delivery refused this way is worded for the listener", () =>
    {
        const work = { ...checkedWork({ delayMs: LATEST_MS }, "listener"), className: "SendWelcomeEmail" };

        const refusal = FailureCapture.thrown(() => JobEnvelopeFactory.envelopeFor(work), QueueOptionInvalidError);

        expect(refusal.message).toBe(
            `Listener 'SendWelcomeEmail' cannot run on the queue: its 'delay' option ${JobOptionResolver.DELAY_PAST_STORABLE_TIME}`
        );
        expect(refusal.kind).toBe("listener");
    });

    test("at the latest storable time itself, no delay is made into an envelope and a millisecond of delay is refused", () =>
    {
        freezeClockAt(Instant.LATEST);

        expect(JobEnvelopeFactory.envelopeFor(checkedWork({ delayMs: 0 })).availableAt.toEpochMilliseconds()).toBe(LATEST_MS);
        expect(FailureCapture.thrown(() => JobEnvelopeFactory.envelopeFor(checkedWork({ delayMs: 1 })), QueueOptionInvalidError).option)
            .toBe("delay");
    });
});
