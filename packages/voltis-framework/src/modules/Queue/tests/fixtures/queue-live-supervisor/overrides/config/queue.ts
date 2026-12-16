// Composed over `queue-live-app` as `config/queue.ts`.
/**
 * The base file's settings for the supervisor's live cases, with a
 * database queue connection, `missing`, whose tables no case creates, so a
 * worker started on it exits before it is ready. Finished jobs are not
 * kept, so no worker has a prune entry to queue on the framework's own
 * queue beside the jobs a case counts. `worker.drainTimeout` stays 1.5
 * seconds, so a worker the supervisor stops is gone within seconds, and
 * `worker.blockedThreadGrace` 5 seconds, so a worker its lease thread kills
 * is killed within seconds of its job's timeout.
 */
import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";

export const queueConfig: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
        database: { driver: "database", connection: "primary" },
        missing: {
            driver: "database",
            connection: "primary",
            tables: {
                jobs: "sup_missing_jobs",
                failed: "sup_missing_failed_jobs",
                finished: "sup_missing_finished_jobs",
                schedules: "sup_missing_job_schedules",
            },
        },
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
        blockedThreadGrace: Duration.ofSeconds(5),
    },
    finishedJobs: { enabled: false, retention: Duration.ofDays(7) },
};
