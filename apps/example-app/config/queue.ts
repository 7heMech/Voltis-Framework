import { env } from 'voltis/config';
import { Duration } from 'voltis/datetime';
import { Backoff, LeaseLost } from 'voltis/job';
import type { QueueConfigShape } from 'voltis/queue';

export const queueConfig: QueueConfigShape = {
    /**
     * The connection a job goes on when neither the call nor its class names
     * one. 'sync' runs a job at once, inside the process that queues it, so it
     * needs no worker and a slow job holds up its request. 'database' stores
     * it for a worker to run: `bun voltis queue:install-tables` creates the
     * tables.
     */
    default: env<string>('QUEUE_CONNECTION', 'sync'),

    connections: {
        sync: { driver: 'sync' },

        database: {
            driver: 'database',

            // The connection the tables are on: a name from config/database.ts.
            connection: 'primary',

            // Change a name if your app already has a table called that.
            tables: { jobs: 'jobs', failed: 'failed_jobs', finished: 'finished_jobs', schedules: 'job_schedules' },
        },
    },

    /**
     * The queue a job goes on when neither the call nor its class names one.
     * Any name but 'voltis', the queue the framework keeps for its own jobs.
     */
    defaultQueue: 'default',

    /**
     * What a job gets when neither the call nor its class says otherwise.
     */
    jobs: {
        maxAttempts: 3,

        // How long one attempt may run. null means no limit.
        timeout: Duration.ofMinutes(5),

        /**
         * How long a job waits before its next attempt: 30 seconds, then 1
         * minute, then 2, and so on, up to an hour. Backoff.fixed(duration)
         * waits the same each time.
         */
        backoff: Backoff.exponential({ from: Duration.ofSeconds(30), upTo: Duration.ofHours(1) }),

        /**
         * What happens when a job's worker is lost, so nobody knows how far it
         * got. LeaseLost.Retry runs it again; LeaseLost.Fail moves it to
         * failed_jobs.
         */
        onLeaseLost: LeaseLost.Retry,
    },

    worker: {
        /**
         * How long a worker holds a job between renewals. It renews by itself
         * while the job runs, so this is how long a crashed worker's job waits
         * before another worker picks it up, not a limit on the job.
         */
        lease: Duration.ofSeconds(60),

        // How long a worker waits before looking again when it found no job.
        pollInterval: Duration.ofSeconds(1),

        /**
         * How long a stopping worker waits for its running job. An orchestrator's
         * grace period must exceed this plus app.shutdown.timeoutMs.
         */
        drainTimeout: Duration.ofSeconds(30),

        /**
         * How long a worker's main thread may stay blocked, past a job's timeout
         * or while the worker exits, before the worker kills its own process so
         * the job's lease lapses for another worker. A job whose code never
         * awaits blocks the main thread. At least 2 seconds.
         */
        blockedThreadGrace: Duration.ofSeconds(30),
    },

    /**
     * Whether a finished job leaves a row in the finished jobs table, and for
     * how long. The framework's own job removes older rows, once an hour: any
     * worker of the connection runs it, whatever queues it was started for.
     */
    finishedJobs: {
        enabled: true,
        retention: Duration.ofDays(7),
    },
};
