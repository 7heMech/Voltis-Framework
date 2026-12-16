import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import type { BackoffPlainData } from "#voltis/modules/Job/Types/BackoffPlainData";
import type { JobPayloadValue } from "#voltis/modules/Job/Types/JobPayloadValue";
import type { QueuedWorkKind } from "#voltis/modules/Job/Types/QueuedWorkKind";

/**
 * One queued job, as a driver stores or runs it. It holds data only, so a
 * driver never sees a class.
 */
export type QueuedJobEnvelope = {
    /** A UUIDv7, the same across every attempt and the job's history rows. */
    readonly id: string;

    readonly queue: string;

    /**
     * What the envelope runs: a job class, or a queued listener and its
     * event.
     */
    readonly kind: QueuedWorkKind;

    /**
     * The class key it runs as, which a worker finds again through the
     * container.
     */
    readonly job: string;

    /**
     * The job's encoded payload, or the queued listener's encoded event:
     * plain data, never text.
     */
    readonly payload: JobPayloadValue;

    /** The attempts used so far. */
    readonly attempts: number;

    readonly maxAttempts: number;

    /** `null` means no limit. */
    readonly timeoutMs: number | null;

    readonly backoff: BackoffPlainData;
    readonly onLeaseLost: LeaseLost;
    readonly runOnce: boolean;

    /** The earliest a worker may run it. */
    readonly availableAt: Instant;

    readonly createdAt: Instant;
};
