import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { QueuedWorkKind } from "@voltis/modules/Job/Types/QueuedWorkKind";
import { QueueOptionInvalidError } from "@voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import type { DeclaredQueueOptions } from "@voltis/modules/Queue/Types/DeclaredQueueOptions";
import type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";
import type { QueueValueRule } from "@voltis/modules/Queue/Types/QueueValueRule";
import type { ResolvedJobOptions } from "@voltis/modules/Queue/Types/ResolvedJobOptions";

/** The job or listener a refusal names. */
type RefusalSubject = {
    readonly className: string;
    readonly kind: QueuedWorkKind;
};

/**
 * Merges a job's options: the call, then its class, then `config/queue.ts`.
 * Each value is checked to its domain wherever it came from, and the result
 * is fully concrete, so nothing downstream meets an absent value. A queued
 * listener's options merge the same way, from its class and config alone.
 * One of the framework's own jobs always goes on the framework's queue, so
 * it may not name one.
 *
 * `runOnce` belongs to the class alone: whether running twice is safe depends
 * on what the job does, not on who queues it. It forces one attempt and
 * `LeaseLost.Fail`, and a declaration that asks for anything else is refused
 * here, naming it, rather than quietly overruled.
 */
export class JobOptionResolver
{
    public static readonly displayName: string = "JobOptionResolver";

    public constructor(private readonly settings: QueueSettings) {}

    /** `className` and `kind` name the job or the listener in a refusal. */
    public resolve(
        declaredOptions: DeclaredQueueOptions,
        className: string,
        kind: QueuedWorkKind,
        callOptions: QueueOptions | undefined
    ): ResolvedJobOptions
    {
        const subject: RefusalSubject = { className: className, kind: kind };
        const runOnce = JobOptionResolver.resolveRunOnce(declaredOptions, subject);
        const queue = JobOptionResolver.declared(callOptions?.queue, declaredOptions.queue);
        const connection = JobOptionResolver.declared(callOptions?.connection, declaredOptions.connection);
        const delay = JobOptionResolver.declared(callOptions?.delay, declaredOptions.delay);
        const timeout = JobOptionResolver.declared(callOptions?.timeout, declaredOptions.timeout);
        const backoff = JobOptionResolver.declared(callOptions?.backoff, declaredOptions.backoff);
        const maxAttempts = JobOptionResolver.declared(callOptions?.maxAttempts, declaredOptions.maxAttempts);
        const onLeaseLost = JobOptionResolver.declared(callOptions?.onLeaseLost, declaredOptions.onLeaseLost);

        if (kind === "framework" && queue !== undefined)
        {
            throw new QueueOptionInvalidError(
                className,
                kind,
                "queue",
                "cannot be set on one of the framework's own jobs, which always goes on the framework's queue."
            );
        }

        JobOptionResolver.requireDomain(queue, subject, "queue", QueueValueDomain.APP_QUEUE_NAME);
        JobOptionResolver.requireDomain(delay, subject, "delay", QueueValueDomain.FIXED_DURATION);
        JobOptionResolver.requireDomain(timeout, subject, "timeout", QueueValueDomain.TIMEOUT);
        JobOptionResolver.requireDomain(backoff, subject, "backoff", QueueValueDomain.BACKOFF);
        JobOptionResolver.requireDomain(maxAttempts, subject, "maxAttempts", QueueValueDomain.MAX_ATTEMPTS);
        JobOptionResolver.requireDomain(onLeaseLost, subject, "onLeaseLost", QueueValueDomain.ON_LEASE_LOST);

        if (runOnce)
        {
            JobOptionResolver.requireNoContradictionOfRunOnce(subject, maxAttempts, onLeaseLost);
        }

        return {
            connection: connection ?? this.settings.defaultConnection,
            // A framework job always goes on the framework's own queue,
            // which every worker serves.
            queue: kind === "framework"
                ? QueueValueDomain.INTERNAL_QUEUE_NAME
                : queue ?? this.settings.defaultQueue,
            delayMs: delay?.toMilliseconds() ?? 0,
            maxAttempts: runOnce ? 1 : maxAttempts ?? this.settings.defaultMaxAttempts,
            timeoutMs: timeout === undefined ? this.settings.defaultTimeoutMs : timeout?.toMilliseconds() ?? null,
            backoff: (backoff ?? this.settings.defaultBackoff).toPlainData(),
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

    private static requireDomain(value: unknown, subject: RefusalSubject, option: string, rule: QueueValueRule): void
    {
        if (value !== undefined && rule.accepts(value) === false)
        {
            throw new QueueOptionInvalidError(subject.className, subject.kind, option, rule.requirement);
        }
    }

    private static requireNoContradictionOfRunOnce(
        subject: RefusalSubject,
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
                "contradicts runOnce, which allows one attempt. Remove one of them."
            );
        }

        if (onLeaseLost === LeaseLost.Retry)
        {
            throw new QueueOptionInvalidError(
                subject.className,
                subject.kind,
                "onLeaseLost",
                "contradicts runOnce, which never runs the job again. Remove one of them."
            );
        }
    }
}
