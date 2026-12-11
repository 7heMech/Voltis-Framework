import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { ScheduleRunner } from "#voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { ScheduledRunClaim } from "#voltis/modules/Queue/Scheduling/Types/ScheduledRunClaim";
import type { JobReservation } from "#voltis/modules/Queue/Types/JobReservation";
import type { QueuedJobEnvelope } from "#voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { ReservationResult } from "#voltis/modules/Queue/Types/ReservationResult";

/** What a test names of an envelope: its id always, and anything else it varies. */
export type TestJobEnvelopeOverrides = Partial<QueuedJobEnvelope> & Pick<QueuedJobEnvelope, "id">;

/**
 * Envelopes for suites that hand a driver jobs directly, with no queue
 * manager to build them. Each is a job of a class key no app has, with three
 * attempts, a fixed backoff and no timeout, available and created at
 * `Clock.now()`, so a frozen clock makes its times exact.
 */
export class TestJobEnvelopes
{
    public static readonly displayName: string = "TestJobEnvelopes";

    public static readonly JOB_KEY: string = "modules/Contract/Application/Jobs/ContractJob.ts#ContractJob";

    /**
     * A valid version 7 uuid that sorts after every id with a lower
     * `sequence`, so a test can state which of two jobs queued at the same
     * time a driver takes first.
     */
    public static idAt(sequence: number): string
    {
        if (Number.isSafeInteger(sequence) === false || sequence < 0 || sequence > 0xFFFF_FFFF_FFFF)
        {
            throw new RangeError(`TestJobEnvelopes.idAt() takes a whole number from 0 to 2^48 - 1, not ${sequence}.`);
        }

        return `01970000-0000-7000-8000-${sequence.toString(16).padStart(12, "0")}`;
    }

    public static of(overrides: TestJobEnvelopeOverrides): QueuedJobEnvelope
    {
        return {
            queue: "default",
            kind: "job",
            job: TestJobEnvelopes.JOB_KEY,
            payload: { label: "contract" },
            attempts: 0,
            maxAttempts: 3,
            timeoutMs: null,
            backoff: { kind: "fixed", everyMs: 1_000 },
            onLeaseLost: LeaseLost.Retry,
            runOnce: false,
            ...overrides,
            // Read only when the overrides leave a time out, so a test that
            // gives both needs no clock bound.
            availableAt: overrides.availableAt ?? Clock.now(),
            createdAt: overrides.createdAt ?? Clock.now(),
        };
    }

    /**
     * A claim on one run of a schedule entry, as a worker makes it: a record
     * naming a run due more than `ScheduleRunner.STALE_RECORD_MARGIN_MS`
     * after the framework clock's now is stale, unless the test names
     * another `staleRecordAfter`.
     */
    public static scheduledRunClaim(
        claim: Pick<ScheduledRunClaim, "taskKey" | "dueAt"> & Partial<ScheduledRunClaim>
    ): ScheduledRunClaim
    {
        return {
            jobKey: TestJobEnvelopes.JOB_KEY,
            staleRecordAfter: TestJobEnvelopes.staleRecordAfterNow(),
            ...claim,
        };
    }

    /** What a worker claiming now passes as `staleRecordAfter`. */
    public static staleRecordAfterNow(): Instant
    {
        return Clock.now().plus(Duration.ofMilliseconds(ScheduleRunner.STALE_RECORD_MARGIN_MS));
    }

    /** The reservation a driver answered, failing the test when it answered anything else. */
    public static reservationOf(result: ReservationResult): JobReservation
    {
        if (result.outcome !== "reserved")
        {
            throw new Error(`Expected a reservation, but the driver answered '${result.outcome}'.`);
        }

        return result.reservation;
    }
}
