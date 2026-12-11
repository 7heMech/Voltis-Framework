// Composed over `queue-live-app` as `config/queue.ts`.
/**
 * The base file's settings, with `database` as the default connection, so
 * a `queue:start` given no --connection starts workers that can run, and a
 * database queue connection, `missing`, on the database connection
 * `primary` but with tables no case creates, for a restart whose check
 * must find them missing. The drain is 10 seconds, long enough that a job
 * still running when `queue:stop` is called finishes rather than being
 * stopped by the drain's own timer. Finished jobs are not kept, so no
 * worker schedules the prune of finished jobs. The Auth module's hourly
 * prune is still scheduled on the default connection, so the cases count
 * only the rows outside the framework's own queue.
 */
import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";

export const queueConfig: QueueConfigShape = {
    default: "database",
    connections: {
        sync: { driver: "sync" },
        database: { driver: "database", connection: "primary" },
        missing: {
            driver: "database",
            connection: "primary",
            tables: {
                jobs: "ctl_missing_jobs",
                failed: "ctl_missing_failed_jobs",
                finished: "ctl_missing_finished_jobs",
                schedules: "ctl_missing_job_schedules",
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
        drainTimeout: Duration.ofSeconds(10),
    },
    finishedJobs: { enabled: false, retention: Duration.ofDays(7) },
};
