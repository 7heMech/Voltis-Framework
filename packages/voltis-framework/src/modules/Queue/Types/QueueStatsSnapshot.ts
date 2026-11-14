/** One queue's jobs right now. */
export type QueueSizeRow = {
    readonly queue: string;

    /** Available, and held by no worker. */
    readonly ready: number;

    /** Held by no worker, and not yet available. */
    readonly delayed: number;

    /** Held by a worker whose lease is live. */
    readonly running: number;

    /** Held by a worker whose lease has lapsed, with none yet to reclaim it. */
    readonly lapsed: number;

    /**
     * How long the oldest ready job has been waiting for a worker, or `null`
     * when none is ready. It is what says when more workers are needed.
     */
    readonly oldestReadyWaitMs: number | null;
};

/** A job a worker holds, or held until its lease lapsed. */
export type HeldJobRow = {
    readonly id: string;
    readonly queue: string;

    /** What the row runs: `framework` marks one of the framework's own jobs. */
    readonly kind: string;

    readonly job: string;
    readonly attempts: number;
    readonly workerId: string;

    /** How long since this attempt began. */
    readonly heldForMs: number;
};

export type QueueStatsSnapshot = {
    readonly queues: readonly QueueSizeRow[];
    readonly running: readonly HeldJobRow[];
    readonly lapsed: readonly HeldJobRow[];
    readonly failed: number;
    readonly outcomeUnknown: number;
};
