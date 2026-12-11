// Composed over `queue-live-app` as `config/queue.ts`.
/**
 * The two database queue connections of `queue-two-database-connections.ts`,
 * with finished jobs not kept: the framework then declares no prune entry
 * on either, and a prune queued before the setting changed removes nothing.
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
    finishedJobs: { enabled: false, retention: Duration.ofDays(7) },
};
