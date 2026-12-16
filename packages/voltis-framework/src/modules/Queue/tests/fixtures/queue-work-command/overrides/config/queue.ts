// Composed over `queue-live-app` as `config/queue.ts`.
/**
 * The base file's settings, with a database queue connection for each way
 * `queue:work` can be refused: `missing`, on the database connection
 * `primary` but with tables no case creates, and `unreachable`, on a
 * database connection whose port nothing listens on. Finished jobs are not
 * kept, so no worker has a prune entry to queue on the framework's queue
 * while a case counts the jobs it took.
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
                jobs: "cmd_missing_jobs",
                failed: "cmd_missing_failed_jobs",
                finished: "cmd_missing_finished_jobs",
                schedules: "cmd_missing_job_schedules",
            },
        },
        unreachable: { driver: "database", connection: "unreachable" },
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
