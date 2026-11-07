import type { JobDisposition } from "@voltis/modules/Queue/Types/JobDisposition";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";

/** One job a worker now holds. */
export type JobReservation = {
    readonly lease: JobLease;

    /** Its `attempts` already counts this one. */
    readonly envelope: QueuedJobEnvelope;

    /** The worker that held it when its lease lapsed, or `null` if none did. */
    readonly previousOwner: string | null;

    /**
     * How long it waited for its first worker: the same on every attempt, and
     * no part of a `delay` it was queued with.
     */
    readonly waitMs: number;

    /** Why its previous attempt failed, or `null` if none has. */
    readonly lastError: string | null;

    /** Whether a `runOnce` job has claimed its start. */
    readonly hasStarted: boolean;

    readonly disposition: JobDisposition;
};
