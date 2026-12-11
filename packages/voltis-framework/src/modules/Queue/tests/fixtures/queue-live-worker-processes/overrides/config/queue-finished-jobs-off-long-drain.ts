// Composed over `queue-live-app` as `config/queue.ts`.
/**
 * As `queue-finished-jobs-off.ts`, with a drain of 10 seconds: long enough
 * that a job stopped within a second or two of a second press was stopped
 * by that press, never by the drain's own timer.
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
