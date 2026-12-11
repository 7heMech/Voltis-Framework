import { afterEach, describe, expect, test } from "bun:test";

import { Clock } from "#voltis/modules/DateTime/Clock";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { SystemClock } from "#voltis/modules/DateTime/SystemClock";
import { ScheduleRunner } from "#voltis/modules/Queue/Scheduling/ScheduleRunner";
import { TestJobEnvelopes } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * The envelopes the queue suites hand drivers directly. Their ids decide
 * which of two jobs queued at one time a driver takes first, so a builder
 * whose ids did not sort by sequence would make an ordering case pass or
 * fail by accident.
 */

const UUID_VERSION_7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

afterEach(() =>
{
    Clock.bind(new SystemClock());
});

describe("TestJobEnvelopes", () =>
{
    test("idAt() gives a version 7 uuid, and ids sort as their sequences do, past one hex digit", () =>
    {
        const sequences = [0, 1, 9, 10, 15, 16, 255, 256, 0xFFFF_FFFF_FFFF];
        const ids = sequences.map((sequence) => TestJobEnvelopes.idAt(sequence));

        for (const id of ids)
        {
            expect(id).toMatch(UUID_VERSION_7);
        }

        expect([...ids].reverse().sort()).toEqual(ids);
        expect(new Set(ids).size).toBe(ids.length);
    });

    test("idAt() refuses a sequence its twelve hex digits cannot hold, so two ids never collide", () =>
    {
        for (const sequence of [-1, 0.5, Number.NaN, Infinity, 2 ** 48, Number.MAX_SAFE_INTEGER + 1])
        {
            expect(() => TestJobEnvelopes.idAt(sequence)).toThrow("takes a whole number from 0 to 2^48 - 1");
        }
    });

    test("of() is an unstarted job of three attempts, available and created at the framework clock's now", () =>
    {
        const now = Instant.fromIso("2026-11-10T09:30:00.000Z");

        Clock.bind(new FrozenClock(now));

        const envelope = TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) });

        expect(envelope.kind).toBe("job");
        expect(envelope.job).toBe(TestJobEnvelopes.JOB_KEY);
        expect(envelope.attempts).toBe(0);
        expect(envelope.maxAttempts).toBe(3);
        expect(envelope.runOnce).toBe(false);
        expect(envelope.availableAt.equals(now)).toBe(true);
        expect(envelope.createdAt.equals(now)).toBe(true);
    });

    test("of() takes every field a test names over its defaults", () =>
    {
        const envelope = TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "documents", payload: null, timeoutMs: 5_000 });

        expect(envelope.queue).toBe("documents");
        expect(envelope.payload).toBe(null);
        expect(envelope.timeoutMs).toBe(5_000);
    });

    test("scheduledRunClaim() takes the runner's stale-record margin from the framework clock's now, and every field a test names over its defaults", () =>
    {
        const now = Instant.fromIso("2026-11-12T09:00:00.000Z");

        Clock.bind(new FrozenClock(now));

        const claim = TestJobEnvelopes.scheduledRunClaim({ taskKey: "entry", dueAt: now });

        expect(claim.jobKey).toBe(TestJobEnvelopes.JOB_KEY);
        expect(claim.staleRecordAfter.toEpochMilliseconds() - now.toEpochMilliseconds()).toBe(ScheduleRunner.STALE_RECORD_MARGIN_MS);
        expect(TestJobEnvelopes.scheduledRunClaim({ taskKey: "entry", dueAt: now, jobKey: "other", staleRecordAfter: now }))
            .toEqual({ taskKey: "entry", dueAt: now, jobKey: "other", staleRecordAfter: now });
    });

    test("reservationOf() hands back a reservation, and throws naming what the driver answered otherwise", () =>
    {
        const reservation = {
            lease: { jobId: TestJobEnvelopes.idAt(1), workerId: "worker-a" },
            envelope: TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), attempts: 1 }),
            previousOwner: null,
            waitMs: 0,
            lastError: null,
            hasStarted: false,
            disposition: { action: "run" },
        } as const;

        expect(TestJobEnvelopes.reservationOf({ outcome: "reserved", reservation: reservation })).toBe(reservation);
        expect(() => TestJobEnvelopes.reservationOf({ outcome: "none" })).toThrow("the driver answered 'none'");
        expect(() => TestJobEnvelopes.reservationOf({
            outcome: "invalid",
            lease: { jobId: TestJobEnvelopes.idAt(1), workerId: "worker-a" },
            problem: "attempts",
        })).toThrow("the driver answered 'invalid'");
    });
});
