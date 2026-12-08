// Composed over `queue-live-app` as `config/queue.ts`.
/**
 * The base fixture's queue settings, with finished jobs not kept: the
 * framework then declares no prune entry, so a worker started for one job
 * never queues the hourly prune on the framework's own queue, which every
 * worker takes first, and a case's `--max-jobs=1` worker takes the job the
 * case queued. A finished job is removed from the jobs table, and the
 * worker's "finished" log line says it finished.
 */
import { Duration } from "@voltis/modules/DateTime/Duration";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";

export const queueConfig: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
        database: { driver: "database", connection: "primary" },
    },
    defaultQueue: "default",
    jobs: {
        maxAttempts: 3,
        timeout: Duration.ofSeconds(30),
        backoff: Backoff.fixed(Duration.ofMilliseconds(50)),
        onLeaseLost: LeaseLost.Retry,
    },
    worker: {
        lease: Duration.ofSeconds(3),
        pollInterval: Duration.ofMilliseconds(200),
        drainTimeout: Duration.ofMilliseconds(1_500),
    },
    finishedJobs: { enabled: false, retention: Duration.ofDays(7) },
};
