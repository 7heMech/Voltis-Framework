// Composed over `queue-live-app` as `config/queue.ts`.
/**
 * The base file's settings, with a second database queue connection,
 * `reports`, on the same database connection `primary` but in tables of
 * its own, so a case can tell which connection's finished jobs the
 * framework's prune removed, and that each database queue connection gets
 * a prune entry of its own. Finished jobs are kept for seven days.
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
        reports: {
            driver: "database",
            connection: "primary",
            tables: {
                jobs: "reports_jobs",
                failed: "reports_failed_jobs",
                finished: "reports_finished_jobs",
                schedules: "reports_job_schedules",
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
    },
    finishedJobs: { enabled: true, retention: Duration.ofDays(7) },
};
