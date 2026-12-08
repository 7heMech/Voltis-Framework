import { Duration } from "@voltis/modules/DateTime/Duration";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";

/**
 * The database connection a live case's workers run on, over the database
 * connection `primary` the case composes into `config/database.ts`. Its
 * times are short so a case waits seconds, not minutes: a three-second
 * lease (renewed every second), a 200 ms poll, a 1.5 s drain, a 5 s grace
 * before a lease thread kills a blocked worker, and a 50 ms fixed backoff.
 * `sync` stays the default, so a command that queues a job with no
 * connection named runs it in the command; a case that wants the database
 * driver names it, or composes its own file.
 */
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
        blockedThreadGrace: Duration.ofSeconds(5),
    },
    finishedJobs: { enabled: true, retention: Duration.ofDays(7) },
};
