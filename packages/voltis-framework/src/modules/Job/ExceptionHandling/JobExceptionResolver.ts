import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { ExceptionHandlerIndex } from "#voltis/modules/ExceptionHandling/ExceptionHandlerIndex";
import type {
    JobExceptionHandlerConstructor,
    JobExceptionHandlerMapping,
} from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { writeJobExceptionReport } from "#voltis/modules/Job/ExceptionHandling/writeJobExceptionReport";
import type { JobContext } from "#voltis/modules/Job/JobContext";
import type { JobAttemptLogContext } from "#voltis/modules/Job/Types/JobAttemptLogContext";
import type { JobOutcome } from "#voltis/modules/Job/JobOutcome";

/**
 * Outcome of running the kernel's handlers for one failed attempt.
 * `outcome` is non-null when a handler claimed the decision; `reported`
 * carries the single-log-entry state on to the next layer.
 */
export type JobExceptionResolution = {
    readonly outcome: JobOutcome | null;
    readonly reported: boolean;
};

/**
 * Resolves and runs the kernel's userland exception handlers for the job
 * channel, the sibling of the console's `ConsoleExceptionResolver`. It
 * sits between a job's own handler and the framework's default.
 *
 * Dispatch delegates to the shared `ExceptionHandlerIndex`: closest
 * registered ancestor wins, duplicates rejected at construction.
 */
export class JobExceptionResolver
{
    public static readonly displayName: string = "JobExceptionResolver";

    private readonly handlerIndex: ExceptionHandlerIndex<JobExceptionHandlerConstructor>;
    private readonly serviceContainer: ServiceContainer;

    public constructor(serviceContainer: ServiceContainer, mappings: readonly JobExceptionHandlerMapping[])
    {
        this.serviceContainer = serviceContainer;
        this.handlerIndex = new ExceptionHandlerIndex(mappings);
    }

    public async resolveAndRun(
        error: unknown,
        context: JobContext,
        requestScopedInstanceStore: RequestScopedInstanceStore,
        alreadyReported: boolean,
        attemptLogContext: JobAttemptLogContext
    ): Promise<JobExceptionResolution>
    {
        const HandlerClass = this.handlerIndex.findHandlerFor(error);

        if (HandlerClass === null)
        {
            return { outcome: null, reported: alreadyReported };
        }

        const handler = await this.serviceContainer.resolve(HandlerClass, requestScopedInstanceStore);

        if (alreadyReported === false)
        {
            writeJobExceptionReport(handler.report(error, context), attemptLogContext);
        }

        const outcome = await handler.render(error, context);

        return { outcome: outcome, reported: true };
    }
}
