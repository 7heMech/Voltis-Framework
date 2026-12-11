import { Instant } from "#voltis/modules/DateTime/Instant";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import type { QueueValueRule } from "#voltis/modules/Queue/Types/QueueValueRule";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * The domains the queue's settings and options share, so a value means the
 * same in `config/queue.ts`, on a job class and on a call. A bound here is a
 * mechanical edge, never a taste: what a timer can arm, what an `integer`
 * column can hold, what `--queue` can parse.
 *
 * Durations and backoffs are recognised without `instanceof`, because
 * `config/*.ts` and userland classes can hold them from another bundle copy.
 */
export class QueueValueDomain
{
    public static readonly displayName: string = "QueueValueDomain";

    /**
     * One below the most an `integer` column holds, which is where attempts
     * are counted: the count runs one past `maxAttempts` when a worker crashes
     * on the last attempt, and that count has to fit too.
     */
    public static readonly MAXIMUM_ATTEMPTS: number = 2_147_483_646;

    /** Past this, `setTimeout` fires at once. */
    public static readonly MAXIMUM_TIMER_WINDOW_MS: number = PromiseSettlement.MAX_WINDOW_MS;

    /**
     * The shortest `worker.blockedThreadGrace`: two of the pings a lease
     * thread sends a stopping worker's main thread, one a second
     * (`LeaseThread.EXIT_WATCH_PING_INTERVAL_MS`). The thread takes the
     * main thread to be blocked when its last answer is older than the
     * grace, and a main thread that is working answers each ping only once
     * the ping arrives, so a grace no longer than the time between pings
     * would kill a main thread that is answering. It is declared here so
     * validating the config does not load the thread's code; a unit test
     * keeps it at twice the ping interval.
     */
    public static readonly MINIMUM_BLOCKED_THREAD_GRACE_MS: number = 2_000;

    /**
     * The longest `worker.blockedThreadGrace`. The lease thread arms a
     * stretch's deadline plus the grace as one timer, which takes a whole
     * number of milliseconds no larger than the largest safe integer, and
     * the longest deadline a stretch can have is the longest a timer can
     * arm (a job's timeout, or one lease), so the grace may be at most what
     * is left after that: about 285,000 years. A longer one would pass the
     * boot and stop the thread at its first deadline.
     */
    public static readonly MAXIMUM_BLOCKED_THREAD_GRACE_MS: number =
        Number.MAX_SAFE_INTEGER - QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS;

    /**
     * The furthest from 1970 an `Instant` reaches, in milliseconds either
     * way (13 September 275760 at the far end), and so the latest time the
     * queue can store, since Postgres stores later ones still. A time read
     * back from a row is judged against it, and no wait may end after it.
     */
    public static readonly MAXIMUM_EPOCH_MS: number = Instant.LATEST.toEpochMilliseconds();

    /**
     * The queue the framework keeps for its own jobs. Every worker serves
     * it, whatever queues it was started for, and nothing an application
     * supplies may name it.
     */
    public static readonly INTERNAL_QUEUE_NAME: string = "voltis";

    /**
     * Any queue name a row can hold, the framework's own included. An
     * application's own names are judged by {@link APP_QUEUE_NAME}.
     */
    public static readonly QUEUE_NAME: QueueValueRule = {
        requirement:
            "must be a non-empty name with no whitespace, commas, control characters or invisible formatting " +
            "characters, such as a zero-width space or a right-to-left override.",
        accepts: QueueValueDomain.isQueueName,
    };

    /**
     * A queue name an application supplies: on a job or a queued listener,
     * on a call, in `config/queue.ts`, or after `--queue`.
     */
    public static readonly APP_QUEUE_NAME: QueueValueRule = {
        requirement:
            "must be a non-empty name with no whitespace, commas, control characters or invisible formatting " +
            "characters, such as a zero-width space or a right-to-left override, and not " +
            `'${QueueValueDomain.INTERNAL_QUEUE_NAME}', the queue the framework keeps for its own jobs.`,
        accepts: QueueValueDomain.isAppQueueName,
    };

    public static readonly MAX_ATTEMPTS: QueueValueRule = {
        requirement: `must be a whole number from 1 to ${QueueValueDomain.MAXIMUM_ATTEMPTS}.`,
        accepts: QueueValueDomain.isMaxAttempts,
    };

    public static readonly TIMEOUT: QueueValueRule = {
        requirement:
            "must be null for no limit, or a Duration of a fixed length, so not months or years, " +
            "longer than zero and no longer than a timer can arm (about 24 days).",
        accepts: QueueValueDomain.isTimeout,
    };

    public static readonly TIMER_WINDOW: QueueValueRule = {
        requirement:
            "must be a Duration of a fixed length, so not months or years, " +
            "longer than zero and no longer than a timer can arm (about 24 days).",
        accepts: QueueValueDomain.isTimerWindow,
    };

    public static readonly TIMER_WINDOW_OR_ZERO: QueueValueRule = {
        requirement:
            "must be a Duration of a fixed length, so not months or years, " +
            "not negative and no longer than a timer can arm (about 24 days).",
        accepts: QueueValueDomain.isTimerWindowOrZero,
    };

    public static readonly BLOCKED_THREAD_GRACE: QueueValueRule = {
        requirement:
            "must be a Duration of a fixed length, so not months or years, of at least 2 seconds, since a " +
            "stopping worker's lease thread asks its main thread to answer once a second and a shorter grace " +
            "could kill a main thread that is answering, and no longer than about 285,000 years, the most a " +
            "timer can arm beyond the longest deadline.",
        accepts: QueueValueDomain.isBlockedThreadGrace,
    };

    public static readonly FIXED_DURATION: QueueValueRule = {
        requirement: "must be a Duration of a fixed length, so not months or years, and not negative.",
        accepts: QueueValueDomain.isFixedDuration,
    };

    public static readonly BACKOFF: QueueValueRule = {
        requirement: "must be a Backoff, from Backoff.fixed() or Backoff.exponential().",
        accepts: Backoff.isBackoff,
    };

    public static readonly ON_LEASE_LOST: QueueValueRule = {
        requirement: "must be LeaseLost.Retry or LeaseLost.Fail.",
        accepts: QueueValueDomain.isOnLeaseLost,
    };

    /**
     * Whether a wait of `waitMs`, starting at `fromEpochMs`, ends by
     * {@link MAXIMUM_EPOCH_MS}, so the time it ends can be stored.
     */
    public static endsByLatestStorableTime(fromEpochMs: number, waitMs: number): boolean
    {
        return fromEpochMs + waitMs <= QueueValueDomain.MAXIMUM_EPOCH_MS;
    }

    /**
     * A `Duration`'s length in whole milliseconds, or `null` when `value` is
     * not a duration, or has no fixed length because it holds months or years.
     */
    public static fixedMillisecondsOf(value: unknown): number | null
    {
        if (typeof value !== "object" || value === null)
        {
            return null;
        }

        const hasCalendarUnits: unknown = Reflect.get(value, "hasCalendarUnits");
        const toMilliseconds: unknown = Reflect.get(value, "toMilliseconds");

        if (typeof hasCalendarUnits !== "function" || typeof toMilliseconds !== "function")
        {
            return null;
        }

        if (hasCalendarUnits.call(value) === true)
        {
            return null;
        }

        const milliseconds: unknown = toMilliseconds.call(value);

        return typeof milliseconds === "number" && Number.isSafeInteger(milliseconds) ? milliseconds : null;
    }

    /**
     * A queue name travels in `--queue=documents,default` and in terminal
     * output, and is stored as text, so whitespace, commas, control characters
     * and lone surrogates are all out. So are format characters (`\p{Cf}`),
     * which a terminal does not show or which reorder the text around them,
     * so two names that look the same could name two queues.
     */
    private static isQueueName(value: unknown): boolean
    {
        return typeof value === "string" && value.isWellFormed() && /^[^\s,\p{Cc}\p{Cf}]+$/u.test(value);
    }

    private static isAppQueueName(value: unknown): boolean
    {
        return QueueValueDomain.isQueueName(value) && value !== QueueValueDomain.INTERNAL_QUEUE_NAME;
    }

    private static isMaxAttempts(value: unknown): boolean
    {
        return typeof value === "number"
            && Number.isSafeInteger(value)
            && value >= 1
            && value <= QueueValueDomain.MAXIMUM_ATTEMPTS;
    }

    private static isTimeout(value: unknown): boolean
    {
        return value === null || QueueValueDomain.isTimerWindow(value);
    }

    private static isTimerWindow(value: unknown): boolean
    {
        const milliseconds = QueueValueDomain.fixedMillisecondsOf(value);

        return milliseconds !== null && milliseconds > 0 && milliseconds <= QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS;
    }

    private static isTimerWindowOrZero(value: unknown): boolean
    {
        const milliseconds = QueueValueDomain.fixedMillisecondsOf(value);

        return milliseconds !== null && milliseconds >= 0 && milliseconds <= QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS;
    }

    private static isBlockedThreadGrace(value: unknown): boolean
    {
        const milliseconds = QueueValueDomain.fixedMillisecondsOf(value);

        return milliseconds !== null
            && milliseconds >= QueueValueDomain.MINIMUM_BLOCKED_THREAD_GRACE_MS
            && milliseconds <= QueueValueDomain.MAXIMUM_BLOCKED_THREAD_GRACE_MS;
    }

    private static isFixedDuration(value: unknown): boolean
    {
        const milliseconds = QueueValueDomain.fixedMillisecondsOf(value);

        return milliseconds !== null && milliseconds >= 0;
    }

    private static isOnLeaseLost(value: unknown): boolean
    {
        return value === LeaseLost.Retry || value === LeaseLost.Fail;
    }
}
