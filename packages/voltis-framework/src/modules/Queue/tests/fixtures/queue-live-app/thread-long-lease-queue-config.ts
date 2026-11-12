import { Duration } from "@voltis/modules/DateTime/Duration";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";

// Composed in as `config/queue.ts`: the fixture's own queue settings with a
// 70-second lease in place of its three seconds. A worker retries a
// settlement through a database outage for up to one lease, and backs off
// from 1 s doubling to 30 s, so its tries come 1, 3, 7, 15, 31 and 61
// seconds after the first; a lease of 70 seconds lets it reach the try at
// 61 seconds, past a job's one-second timeout plus the lease thread's
// 30-second grace.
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
        lease: Duration.ofSeconds(70),
        pollInterval: Duration.ofMilliseconds(200),
        drainTimeout: Duration.ofMilliseconds(1_500),
    },
    finishedJobs: { enabled: true, retention: Duration.ofDays(7) },
};
