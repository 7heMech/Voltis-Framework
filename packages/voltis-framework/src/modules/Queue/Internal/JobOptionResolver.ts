import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Backoff } from "@voltis/modules/Job/Backoff";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { QueuedWorkKind } from "@voltis/modules/Job/Types/QueuedWorkKind";
import { QueueOptionInvalidError } from "@voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import type { DeclaredQueueOptions } from "@voltis/modules/Queue/Types/DeclaredQueueOptions";
import type { FrameworkJobQueueChoice } from "@voltis/modules/Queue/Types/FrameworkJobQueueChoice";
import type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";
import type { QueueValueRule } from "@voltis/modules/Queue/Types/QueueValueRule";
import type { ResolvedJobOptions } from "@voltis/modules/Queue/Types/ResolvedJobOptions";

/** The job or listener a refusal names. */
type RefusalSubject = {
    readonly className: string;
    readonly kind: QueuedWorkKind;
};

/** Where an option's value came from: the call that queued the job, or its class. */
type OptionOrigin = "call" | "class";

/**
 * Merges a job's options: the call, then its class, then `config/queue.ts`.
 * Each value is checked to its domain where it came from, the call's and the
 * class's alike, so a class declaring a value outside its domain is refused
 * on every push, a push whose call overrides that value included, and the
 * refusal says when the value is the class's. The result is fully concrete,
 * so nothing downstream meets an absent value. A queued
 * listener's options merge the same way, from its class and config alone.
 * One of the framework's own jobs goes on the framework's queue, and may
 * not name one, unless it is queued for an application's queue, where its
 * queue is chosen as a job's is.
 *
 * `runOnce` belongs to the class alone: whether running twice is safe depends
 * on what the job does, not on who queues it. It forces one attempt and
 * `LeaseLost.Fail`, and a declaration that asks for anything else is refused
 * here, naming it, rather than quietly overruled.
 *
 * A wait must end by the latest time the queue can store, 13 September
 * 275760, the latest an `Instant` holds, judged from now: the delay, and the
 * longest wait the backoff gives before the job's last retry, counted from
 * the end of the delay. A wait past it could never be stored, so the job
 * could never run, or never be retried. When the backoff's wait fits on its
 * own but not after the delay, the refusal names the delay, since the delay
 * is what leaves no room for the retries, whichever of the call, the class
 * or the config gave the backoff. It names the backoff only when the
 * backoff's wait alone, counted from now, would end past that time.
 */
export class JobOptionResolver
{
    public static readonly displayName: string = "JobOptionResolver";

    /** Why a delay is refused when it would end past the latest time the queue can store. */
    public static readonly DELAY_PAST_STORABLE_TIME: string =
        "is so long that it would end after 13 September 275760, the latest time the queue can store, so the " +
        "job could never run.";

    /**
     * Why a delay is refused when it ends in time, but leaves no room for the
     * wait the job's backoff gives before its last retry.
     */
    public static readonly DELAY_LEAVES_NO_ROOM_FOR_RETRIES: string =
        "is so long that the job's retries could not be stored: counted from the end of the delay, the wait its " +
        "backoff gives before its last retry would end after 13 September 275760, the latest time the queue can " +
        "store. Shorten the delay, or give the job fewer attempts or a shorter backoff.";

    /**
     * Why a backoff is refused when its wait before the last retry, counted
     * from now, would end past the latest time the queue can store.
     */
    public static readonly BACKOFF_PAST_STORABLE_TIME: string =
        "waits so long before the job's last retry that the wait would end after 13 September 275760, the latest " +
        "time the queue can store, even with no delay. A backoff the call and the class do not declare is the one in " +
        "queue.jobs.backoff.";

    /**
     * Begins a refusal of a value the class declares, as opposed to one the
     * call passes.
     */
    public static readonly DECLARED_ON_CLASS: string = "(declared on its class) ";

    public constructor(private readonly settings: QueueSettings) {}

    /**
     * `className` and `kind` name the job or the listener in a refusal.
     * `frameworkJobQueue` is read for one of the framework's own jobs
     * alone, and says which queue it goes on.
     */
    public resolve(
        declaredOptions: DeclaredQueueOptions,
        className: string,
        kind: QueuedWorkKind,
        callOptions: QueueOptions | undefined,
        frameworkJobQueue: FrameworkJobQueueChoice = "framework-queue"
    ): ResolvedJobOptions
    {
        const goesOnFrameworkQueue = kind === "framework" && frameworkJobQueue === "framework-queue";
        const subject: RefusalSubject = { className: className, kind: kind };
        const runOnce = JobOptionResolver.resolveRunOnce(declaredOptions, subject);

        const queue = JobOptionResolver.declared(callOptions?.queue, declaredOptions.queue);
        const connection = JobOptionResolver.declared(callOptions?.connection, declaredOptions.connection);
        const delay = JobOptionResolver.declared(callOptions?.delay, declaredOptions.delay);
        const timeout = JobOptionResolver.declared(callOptions?.timeout, declaredOptions.timeout);
        const backoff = JobOptionResolver.declared(callOptions?.backoff, declaredOptions.backoff);
        const maxAttempts = JobOptionResolver.declared(callOptions?.maxAttempts, declaredOptions.maxAttempts);
        const onLeaseLost = JobOptionResolver.declared(callOptions?.onLeaseLost, declaredOptions.onLeaseLost);

        if (goesOnFrameworkQueue && queue !== undefined)
        {
            throw new QueueOptionInvalidError(
                className,
                kind,
                "queue",
                "cannot be set on one of the framework's own jobs that goes on the framework's queue."
            );
        }

        if (callOptions !== undefined)
        {
            JobOptionResolver.requireValuesInDomain(callOptions, subject, "call", runOnce);
        }

        JobOptionResolver.requireValuesInDomain(declaredOptions, subject, "class", runOnce);

        const resolvedDelayMs = delay?.toMilliseconds() ?? 0;
        const resolvedMaxAttempts = runOnce ? 1 : maxAttempts ?? this.settings.defaultMaxAttempts;
        const resolvedBackoff = backoff ?? this.settings.defaultBackoff;

        JobOptionResolver.requireWaitsStorable(subject, resolvedDelayMs, resolvedBackoff, resolvedMaxAttempts);

        return {
            connection: connection ?? this.settings.defaultConnection,
            // The framework's own queue is the one every worker serves.
            queue: goesOnFrameworkQueue
                ? QueueValueDomain.INTERNAL_QUEUE_NAME
                : queue ?? this.settings.defaultQueue,
            delayMs: resolvedDelayMs,
            maxAttempts: resolvedMaxAttempts,
            timeoutMs: timeout === undefined ? this.settings.defaultTimeoutMs : timeout?.toMilliseconds() ?? null,
            backoff: resolvedBackoff.toPlainData(),
            onLeaseLost: runOnce ? LeaseLost.Fail : onLeaseLost ?? this.settings.defaultOnLeaseLost,
            runOnce: runOnce,
        };
    }

    /**
     * The first value declared, the call's before the class's. `null` is a
     * value: it means no limit.
     */
    private static declared<ValueType>(fromCall: ValueType | undefined, fromClass: ValueType | undefined): ValueType | undefined
    {
        return fromCall === undefined ? fromClass : fromCall;
    }

    private static resolveRunOnce(declaredOptions: DeclaredQueueOptions, subject: RefusalSubject): boolean
    {
        const runOnce: unknown = declaredOptions.runOnce;

        if (runOnce !== undefined && typeof runOnce !== "boolean")
        {
            throw new QueueOptionInvalidError(subject.className, subject.kind, "runOnce", "must be true or false.");
        }

        return runOnce === true;
    }

    /**
     * Judges the values one source declares: the call's, or the class's.
     * `runOnce` is the class's, and a value from either source that
     * contradicts it is refused.
     */
    private static requireValuesInDomain(
        values: QueueOptions | DeclaredQueueOptions,
        subject: RefusalSubject,
        origin: OptionOrigin,
        runOnce: boolean
    ): void
    {
        JobOptionResolver.requireDomain(values.queue, subject, origin, "queue", QueueValueDomain.APP_QUEUE_NAME);
        JobOptionResolver.requireDomain(values.delay, subject, origin, "delay", QueueValueDomain.FIXED_DURATION);
        JobOptionResolver.requireDomain(values.timeout, subject, origin, "timeout", QueueValueDomain.TIMEOUT);
        JobOptionResolver.requireDomain(values.backoff, subject, origin, "backoff", QueueValueDomain.BACKOFF);
        JobOptionResolver.requireDomain(values.maxAttempts, subject, origin, "maxAttempts", QueueValueDomain.MAX_ATTEMPTS);
        JobOptionResolver.requireDomain(values.onLeaseLost, subject, origin, "onLeaseLost", QueueValueDomain.ON_LEASE_LOST);

        if (runOnce)
        {
            JobOptionResolver.requireNoContradictionOfRunOnce(subject, origin, values.maxAttempts, values.onLeaseLost);
        }
    }

    private static requireDomain(
        value: unknown,
        subject: RefusalSubject,
        origin: OptionOrigin,
        option: string,
        rule: QueueValueRule
    ): void
    {
        if (value !== undefined && rule.accepts(value) === false)
        {
            throw new QueueOptionInvalidError(
                subject.className,
                subject.kind,
                option,
                `${JobOptionResolver.originNote(origin)}${rule.requirement}`
            );
        }
    }

    /**
     * Says that a refused value is the class's, which the call may have
     * overridden, so a reader never looks for it in the call.
     */
    private static originNote(origin: OptionOrigin): string
    {
        switch (origin)
        {
            case "call":
                return "";
            case "class":
                return JobOptionResolver.DECLARED_ON_CLASS;
        }
    }

    /**
     * A backoff only grows, so the wait before the last retry, after
     * attempt `maxAttempts - 1`, is the longest it gives. A job of one
     * attempt is never retried, so its backoff is not judged. A retry wait
     * that fits from now but not from the end of the delay is the delay's
     * doing, so it is the delay that is refused.
     */
    private static requireWaitsStorable(
        subject: RefusalSubject,
        delayMs: number,
        backoff: Backoff,
        maxAttempts: number
    ): void
    {
        const nowMs = Clock.now().toEpochMilliseconds();

        if (QueueValueDomain.endsByLatestStorableTime(nowMs, delayMs) === false)
        {
            throw new QueueOptionInvalidError(
                subject.className,
                subject.kind,
                "delay",
                JobOptionResolver.DELAY_PAST_STORABLE_TIME
            );
        }

        if (maxAttempts < 2)
        {
            return;
        }

        const longestRetryWaitMs = backoff.delayForAttempt(maxAttempts - 1).toMilliseconds();

        if (QueueValueDomain.endsByLatestStorableTime(nowMs + delayMs, longestRetryWaitMs))
        {
            return;
        }

        if (QueueValueDomain.endsByLatestStorableTime(nowMs, longestRetryWaitMs) === false)
        {
            throw new QueueOptionInvalidError(
                subject.className,
                subject.kind,
                "backoff",
                JobOptionResolver.BACKOFF_PAST_STORABLE_TIME
            );
        }

        throw new QueueOptionInvalidError(
            subject.className,
            subject.kind,
            "delay",
            JobOptionResolver.DELAY_LEAVES_NO_ROOM_FOR_RETRIES
        );
    }

    private static requireNoContradictionOfRunOnce(
        subject: RefusalSubject,
        origin: OptionOrigin,
        maxAttempts: number | undefined,
        onLeaseLost: LeaseLost | undefined
    ): void
    {
        if (maxAttempts !== undefined && maxAttempts !== 1)
        {
            throw new QueueOptionInvalidError(
                subject.className,
                subject.kind,
                "maxAttempts",
                `${JobOptionResolver.originNote(origin)}contradicts runOnce, which allows one attempt. Remove one of them.`
            );
        }

        if (onLeaseLost === LeaseLost.Retry)
        {
            throw new QueueOptionInvalidError(
                subject.className,
                subject.kind,
                "onLeaseLost",
                `${JobOptionResolver.originNote(origin)}contradicts runOnce, which never runs the job again. Remove one ` +
                "of them."
            );
        }
    }
}
