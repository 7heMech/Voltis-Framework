import { Clock } from "@voltis/modules/DateTime/Clock";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { JobReservation } from "@voltis/modules/Queue/Types/JobReservation";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { ReservationResult } from "@voltis/modules/Queue/Types/ReservationResult";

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
