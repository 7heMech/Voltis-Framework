import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import { QueueOptionInvalidError } from "@voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";
import type { QueueValueRule } from "@voltis/modules/Queue/Types/QueueValueRule";
import type { ResolvedJobOptions } from "@voltis/modules/Queue/Types/ResolvedJobOptions";

/**
 * Merges a job's options: the call, then its class, then `config/queue.ts`.
 * Each value is checked to its domain wherever it came from, and the result
 * is fully concrete, so nothing downstream meets an absent value.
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

    public resolve(jobClass: JobClass, jobName: string, callOptions: QueueOptions | undefined): ResolvedJobOptions
    {
        const runOnce = JobOptionResolver.resolveRunOnce(jobClass, jobName);
        const queue = JobOptionResolver.declared(callOptions?.queue, jobClass.queue);
        const connection = JobOptionResolver.declared(callOptions?.connection, jobClass.connection);
        const delay = JobOptionResolver.declared(callOptions?.delay, jobClass.delay);
        const timeout = JobOptionResolver.declared(callOptions?.timeout, jobClass.timeout);
        const backoff = JobOptionResolver.declared(callOptions?.backoff, jobClass.backoff);
        const maxAttempts = JobOptionResolver.declared(callOptions?.maxAttempts, jobClass.maxAttempts);
        const onLeaseLost = JobOptionResolver.declared(callOptions?.onLeaseLost, jobClass.onLeaseLost);

        JobOptionResolver.requireDomain(queue, jobName, "queue", QueueValueDomain.QUEUE_NAME);
        JobOptionResolver.requireDomain(delay, jobName, "delay", QueueValueDomain.FIXED_DURATION);
        JobOptionResolver.requireDomain(timeout, jobName, "timeout", QueueValueDomain.TIMEOUT);
        JobOptionResolver.requireDomain(backoff, jobName, "backoff", QueueValueDomain.BACKOFF);
        JobOptionResolver.requireDomain(maxAttempts, jobName, "maxAttempts", QueueValueDomain.MAX_ATTEMPTS);
        JobOptionResolver.requireDomain(onLeaseLost, jobName, "onLeaseLost", QueueValueDomain.ON_LEASE_LOST);

        if (runOnce)
        {
            JobOptionResolver.requireNoContradictionOfRunOnce(jobName, maxAttempts, onLeaseLost);
        }

        return {
            connection: connection ?? this.settings.defaultConnection,
            queue: queue ?? this.settings.defaultQueue,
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

    private static resolveRunOnce(jobClass: JobClass, jobName: string): boolean
    {
        const runOnce: unknown = jobClass.runOnce;

        if (runOnce !== undefined && typeof runOnce !== "boolean")
        {
            throw new QueueOptionInvalidError(jobName, "runOnce", "must be true or false.");
        }

        return runOnce === true;
    }

    private static requireDomain(value: unknown, jobName: string, option: string, rule: QueueValueRule): void
    {
        if (value !== undefined && rule.accepts(value) === false)
        {
            throw new QueueOptionInvalidError(jobName, option, rule.requirement);
        }
    }

    private static requireNoContradictionOfRunOnce(
        jobName: string,
        maxAttempts: number | undefined,
        onLeaseLost: LeaseLost | undefined
    ): void
    {
        if (maxAttempts !== undefined && maxAttempts !== 1)
        {
            throw new QueueOptionInvalidError(
                jobName,
                "maxAttempts",
                "contradicts runOnce, which allows one attempt. Remove one of them."
            );
        }

        if (onLeaseLost === LeaseLost.Retry)
        {
            throw new QueueOptionInvalidError(
                jobName,
                "onLeaseLost",
                "contradicts runOnce, which never runs the job again. Remove one of them."
            );
        }
    }
}
