import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import type { QueueConfigShape, QueueConnectionConfig } from "#voltis/modules/Queue/Config/QueueConfig";

/**
 * The validated `queue.*` tree, with every optional setting filled from the
 * named defaults below, with whether the app runs in production and its
 * default time zone. The shipped
 * `config/queue.ts` writes each default out, so an app sees every setting it
 * can change.
 *
 * Built only from a tree `QueueConfigValidator` has passed, so it reads each
 * duration without judging it again.
 */
export class QueueSettings
{
    public static readonly displayName: string = "QueueSettings";

    public static readonly DEFAULT_QUEUE: string = "default";
    public static readonly DEFAULT_MAX_ATTEMPTS: number = 3;
    public static readonly DEFAULT_JOB_TIMEOUT_MS: number = 5 * 60 * 1000;
    public static readonly DEFAULT_ON_LEASE_LOST: LeaseLost = LeaseLost.Retry;
    public static readonly DEFAULT_LEASE_MS: number = 60 * 1000;
    public static readonly DEFAULT_POLL_INTERVAL_MS: number = 1000;
    public static readonly DEFAULT_DRAIN_TIMEOUT_MS: number = 30 * 1000;
    public static readonly DEFAULT_BLOCKED_THREAD_GRACE_MS: number = 30 * 1000;
    public static readonly DEFAULT_FINISHED_JOB_RETENTION_MS: number = 7 * 24 * 60 * 60 * 1000;

    private constructor(
        public readonly defaultConnection: string,
        public readonly connections: Readonly<Record<string, QueueConnectionConfig>>,
        public readonly defaultQueue: string,
        public readonly defaultMaxAttempts: number,

        /** `null` means no limit. */
        public readonly defaultTimeoutMs: number | null,

        public readonly defaultBackoff: Backoff,
        public readonly defaultOnLeaseLost: LeaseLost,
        public readonly leaseMs: number,
        public readonly pollIntervalMs: number,
        public readonly drainTimeoutMs: number,
        public readonly blockedThreadGraceMs: number,
        public readonly keepsFinishedJobs: boolean,
        public readonly finishedJobRetentionMs: number,
        public readonly isProductionEnvironment: boolean,

        /**
         * The application's `app.timezone`, which a schedule entry is read
         * in when it names no zone of its own, or `null` when the
         * application declares none.
         */
        public readonly appTimeZone: string | null
    ) {}

    public static fromConfig(
        queueConfig: QueueConfigShape,
        isProductionEnvironment: boolean,
        appTimeZone: string | null
    ): QueueSettings
    {
        const configuredTimeout = queueConfig.jobs?.timeout;
        const worker = queueConfig.worker;
        const finishedJobs = queueConfig.finishedJobs;

        return new QueueSettings(
            queueConfig.default,
            queueConfig.connections,
            queueConfig.defaultQueue ?? QueueSettings.DEFAULT_QUEUE,
            queueConfig.jobs?.maxAttempts ?? QueueSettings.DEFAULT_MAX_ATTEMPTS,
            configuredTimeout === undefined
                ? QueueSettings.DEFAULT_JOB_TIMEOUT_MS
                : configuredTimeout?.toMilliseconds() ?? null,
            queueConfig.jobs?.backoff ?? QueueSettings.defaultBackoff(),
            queueConfig.jobs?.onLeaseLost ?? QueueSettings.DEFAULT_ON_LEASE_LOST,
            worker?.lease?.toMilliseconds() ?? QueueSettings.DEFAULT_LEASE_MS,
            worker?.pollInterval?.toMilliseconds() ?? QueueSettings.DEFAULT_POLL_INTERVAL_MS,
            worker?.drainTimeout?.toMilliseconds() ?? QueueSettings.DEFAULT_DRAIN_TIMEOUT_MS,
            worker?.blockedThreadGrace?.toMilliseconds() ?? QueueSettings.DEFAULT_BLOCKED_THREAD_GRACE_MS,
            finishedJobs?.enabled ?? true,
            finishedJobs?.retention?.toMilliseconds() ?? QueueSettings.DEFAULT_FINISHED_JOB_RETENTION_MS,
            isProductionEnvironment,
            appTimeZone
        );
    }

    /** Thirty seconds after the first failure, doubling, up to an hour. */
    private static defaultBackoff(): Backoff
    {
        return Backoff.exponential({ from: Duration.ofSeconds(30), upTo: Duration.ofHours(1) });
    }
}
