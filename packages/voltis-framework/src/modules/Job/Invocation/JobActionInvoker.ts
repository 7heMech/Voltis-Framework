import type { Job } from "#voltis/modules/Application/Job";
import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ParameterMetadata } from "#voltis/modules/Container/Types/ParameterMetadata";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { InvalidJobClassError } from "#voltis/modules/Job/Errors/InvalidJobClassError";
import { writeJobExceptionReport } from "#voltis/modules/Job/ExceptionHandling/writeJobExceptionReport";
import type { JobContext } from "#voltis/modules/Job/JobContext";
import type { JobAttemptLogContext } from "#voltis/modules/Job/Types/JobAttemptLogContext";
import type { JobOutcome } from "#voltis/modules/Job/JobOutcome";
import type { JobClass } from "#voltis/modules/Job/Types/JobClass";
import { log } from "#voltis/modules/Logging/Helpers/log";

export type JobInvocation = {
    readonly jobClass: JobClass;

    /**
     * Whether it is one of the framework's own jobs, whose class the
     * container never scanned, so no parameters can be read off it.
     */
    readonly isFrameworkJob: boolean;

    readonly payload: unknown;
    readonly context: JobContext;

    /** What the lines logged about the attempt name. */
    readonly attemptLogContext: JobAttemptLogContext;

    readonly serviceContainer: ServiceContainer;
    readonly requestScopedInstanceStore: RequestScopedInstanceStore;
};

/**
 * What a job's own exception handler decided. `outcome` is non-null when
 * it claimed the decision; `reported` carries the single-log-entry state
 * on to the next layer.
 */
export type PerJobHandlerResolution = {
    readonly outcome: JobOutcome | null;
    readonly reported: boolean;
};

/**
 * Builds a job from the container, gives it its payload and context, and
 * runs its methods: the sibling of `ConsoleCommandInvoker` and
 * `ControllerActionInvoker`, over the shared `InvocationParameterResolver`.
 *
 * Each call builds a fresh instance, since a job keeps its payload and
 * context on the instance, and an attempt shares nothing with the last.
 */
export class JobActionInvoker
{
    public static readonly displayName: string = "JobActionInvoker";

    public async invokeHandle(invocation: JobInvocation): Promise<void>
    {
        const job = await this.buildJob(invocation);
        const handleArguments = await this.resolveHandleArguments(invocation);

        await job.handle(...handleArguments);
    }

    public async invokeFailedHook(invocation: JobInvocation, error: unknown): Promise<void>
    {
        const job = await this.buildJob(invocation);

        await job.failed(error);
    }

    /**
     * A job's own handler gets the first chance at its failure. A crashing
     * handler must never replace the original failure, which always goes
     * on to the next layer: when `report()` had already run, the crash
     * leaves it marked reported, so no second log entry is written. A
     * failure `alreadyReported` is rendered without being reported again.
     */
    public async runPerJobExceptionHandler(
        error: unknown,
        invocation: JobInvocation,
        alreadyReported: boolean
    ): Promise<PerJobHandlerResolution>
    {
        const HandlerClass = invocation.jobClass.exceptionHandler ?? null;

        if (HandlerClass === null)
        {
            return { outcome: null, reported: alreadyReported };
        }

        let reported = alreadyReported;

        try
        {
            const handler = await invocation.serviceContainer.resolve(HandlerClass, invocation.requestScopedInstanceStore);

            if (alreadyReported === false)
            {
                writeJobExceptionReport(handler.report(error, invocation.context), invocation.attemptLogContext);
            }

            reported = true;

            return { outcome: await handler.render(error, invocation.context), reported: true };
        }
        catch (handlerCrash)
        {
            // The original failure rides beside the crash, as it does when a
            // kernel handler crashes, so the entry says what the handler was
            // handling. When report() had not run, the next layer reports it.
            log().channel("Queue").error("A job's exception handler crashed, so the next layer decides.", {
                ...invocation.attemptLogContext,
                error: ThrownValueDescriber.messageOf(error),
                stack: ThrownValueDescriber.stackOf(error),
                handlerCrash: ThrownValueDescriber.messageOf(handlerCrash),
                handlerStack: ThrownValueDescriber.stackOf(handlerCrash),
            });

            return { outcome: null, reported: reported };
        }
    }

    private async buildJob(invocation: JobInvocation): Promise<Job<unknown>>
    {
        const job = await invocation.serviceContainer.resolve(invocation.jobClass, invocation.requestScopedInstanceStore);

        this.bindJobFields(job, invocation);

        return job;
    }

    /**
     * Assigns the per-attempt fields the `Job` base declares as protected
     * state. Written through a structural cast so the base needs no public
     * initialiser: this step stays off the userland API, and this method
     * is its only writer.
     */
    private bindJobFields(job: Job<unknown>, invocation: JobInvocation): void
    {
        const jobFields = job as unknown as { payload: unknown; context: JobContext };

        jobFields.payload = invocation.payload;
        jobFields.context = invocation.context;
    }

    private async resolveHandleArguments(invocation: JobInvocation): Promise<readonly unknown[]>
    {
        const jobClassMetadata = invocation.serviceContainer.findClassMetadataByConstructor(invocation.jobClass);

        if (jobClassMetadata === null)
        {
            return this.argumentsForUnreadableHandle(invocation);
        }

        const resolvedArguments = await invocation.serviceContainer.getInvocationParameterResolver().resolveMethodParameters({
            owningClassMetadata: jobClassMetadata,
            methodName: "handle",
            frameworkParameterProvider: (parameterMetadata) => this.provideFrameworkParameter(parameterMetadata, invocation),
            requestScopedInstanceStore: invocation.requestScopedInstanceStore,
        });

        return resolvedArguments ?? this.argumentsForUnreadableHandle(invocation);
    }

    private provideFrameworkParameter(parameterMetadata: ParameterMetadata, invocation: JobInvocation): unknown
    {
        return parameterMetadata.declaredTypeName === "JobContext" ? invocation.context : undefined;
    }

    /**
     * The container has no parameters recorded for this `handle()`: one
     * inherited from a base class, or one on a class it never scanned, a
     * framework job's. With none declared, there is nothing to get wrong;
     * with some, passing nothing would fail deep inside the job, so it is
     * refused here, naming the class, with the advice that fits.
     */
    private argumentsForUnreadableHandle(invocation: JobInvocation): readonly unknown[]
    {
        if (invocation.jobClass.prototype.handle.length > 0)
        {
            throw new InvalidJobClassError(
                invocation.context.jobName,
                invocation.isFrameworkJob ? "framework-handle-parameters" : "unreadable-handle-parameters",
                "job"
            );
        }

        return [];
    }
}
