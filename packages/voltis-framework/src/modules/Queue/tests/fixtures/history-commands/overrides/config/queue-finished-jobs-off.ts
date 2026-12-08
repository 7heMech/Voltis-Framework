// Composed over `queue-live-app` as `config/queue.ts`.
/**
 * This file's `config/queue.ts` with finished jobs not kept: no database
 * connection then has the framework's prune entry, and `finished_jobs` is
 * not one of the tables a history command requires.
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
        reports: {
            driver: "database",
            connection: "primary",
            tables: {
                jobs: "hist_reports_jobs",
                failed: "hist_reports_failed_jobs",
                finished: "hist_reports_finished_jobs",
                schedules: "hist_reports_job_schedules",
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
