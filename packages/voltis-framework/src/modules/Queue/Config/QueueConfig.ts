import type { Duration } from "#voltis/modules/DateTime/Duration";
import type { Backoff } from "#voltis/modules/Job/Backoff";
import type { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";

/**
 * A connection whose jobs run at once, inside the process that queued them.
 * It needs no worker and no tables.
 */
export type SyncQueueConnectionConfig = {
    readonly driver: "sync";
};

/**
 * The tables a database connection keeps its jobs in, for an app that needs
 * other names.
 */
export type QueueTableNames = {
    readonly jobs?: string;
    readonly failed?: string;
    readonly finished?: string;
    readonly schedules?: string;
};

/** A connection whose jobs wait in Postgres until a worker runs them. */
export type DatabaseQueueConnectionConfig = {
    readonly driver: "database";

    /** The connection the tables are on: a name from `config/database.ts`. */
    readonly connection: string;

    readonly tables?: QueueTableNames;
};

export type QueueConnectionConfig = SyncQueueConnectionConfig | DatabaseQueueConnectionConfig;

/** What a job gets when neither the call nor its class says otherwise. */
export type QueueJobDefaultsConfig = {
    readonly maxAttempts?: number;

    /** How long one attempt may run. `null` means no limit. */
    readonly timeout?: Duration | null;

    readonly backoff?: Backoff;
    readonly onLeaseLost?: LeaseLost;
};

export type QueueWorkerConfig = {
    /**
     * How long a worker holds a job between renewals, before another may
     * reclaim it.
     */
    readonly lease?: Duration;

    /** How long a worker waits before looking again when it found no job. */
    readonly pollInterval?: Duration;

    /** How long a stopping worker waits for its running job. */
    readonly drainTimeout?: Duration;

    /**
     * How long a worker's main thread may stay blocked before the worker's
     * lease thread kills the process: past a job's timeout, or without
     * answering while the worker exits. At least 2 seconds.
     */
    readonly blockedThreadGrace?: Duration;
};

export type QueueFinishedJobsConfig = {
    /** Whether a finished job leaves a row in `finished_jobs`. */
    readonly enabled?: boolean;

    /** How long those rows are kept. */
    readonly retention?: Duration;
};

/**
 * Type definitions for `config/queue.ts` in userland. `QueueFrameworkModule`
 * reads the whole tree at framework boot: the required keys (`queue.default`,
 * `queue.connections`) fail loud when absent, and every value is checked to
 * its domain before anything is queued. A setting left out takes the default
 * named on `QueueSettings`.
 */
export type QueueConfigShape = {
    /**
     * The connection a job goes on when neither the call nor its class names
     * one.
     */
    readonly default: string;

    readonly connections: Readonly<Record<string, QueueConnectionConfig>>;

    /**
     * The queue a job goes on when neither the call nor its class names one.
     */
    readonly defaultQueue?: string;

    readonly jobs?: QueueJobDefaultsConfig;
    readonly worker?: QueueWorkerConfig;
    readonly finishedJobs?: QueueFinishedJobsConfig;
};
