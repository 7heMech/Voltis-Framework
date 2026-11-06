import { AsyncLocalStorage } from "node:async_hooks";

import { ScopeOutcomeRecorder } from "@voltis/modules/Container/Lifetime/ScopeOutcomeRecorder";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { JobClassNotFoundError } from "@voltis/modules/Job/Errors/JobClassNotFoundError";
import { JobTimedOutError } from "@voltis/modules/Job/Errors/JobTimedOutError";
import { DefaultJobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/DefaultJobExceptionHandler";
import { JobExceptionResolver } from "@voltis/modules/Job/ExceptionHandling/JobExceptionResolver";
import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { writeJobExceptionReport } from "@voltis/modules/Job/ExceptionHandling/writeJobExceptionReport";
import { JobActionInvoker } from "@voltis/modules/Job/Invocation/JobActionInvoker";
import type { JobInvocation } from "@voltis/modules/Job/Invocation/JobActionInvoker";
import { JobContext } from "@voltis/modules/Job/JobContext";
import type { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import { JobProtocol } from "@voltis/modules/Job/JobProtocol";
import { JobPayloadCodec } from "@voltis/modules/Job/Payload/JobPayloadCodec";
import type { JobAttemptRequest } from "@voltis/modules/Job/Types/JobAttemptRequest";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import { log } from "@voltis/modules/Logging/Helpers/log";

export type JobKernelOptions = {
    readonly serviceContainer: ServiceContainer;
    readonly exceptionHandlers: readonly JobExceptionHandlerMapping[];
};

/** How the job's own code ended, or what ended the wait for it. */
type AttemptEnding =
    | { readonly kind: "returned" }
    | { readonly kind: "threw"; readonly error: unknown }
    | { readonly kind: "timed-out"; readonly timeoutMs: number }
    | { readonly kind: "interrupted" };

/** One attempt's shared state, passed down the steps that run it. */
type AttemptRun = {
    readonly request: JobAttemptRequest;
    readonly context: JobContext;
    readonly frame: RequestScopeFrame;
    readonly scopeOutcomeRecorder: ScopeOutcomeRecorder;
    readonly timeoutController: AbortController;
    readonly startedAt: number;
};

/**
 * Runs queued jobs: the job channel's runtime, as `ConsoleKernel` is the
 * console's. A queue driver or worker hands it one attempt at a time.
 *
 * Each attempt is a request of its own. It runs in a `JOB` frame with no
 * parent, over a fresh store it disposes with the attempt's outcome, so
 * the attempt gets its own unit of work, its own request-scoped services,
 * and the request-end report and leak sweep that hang off the store. A
 * frame opened by hand disposes nothing by itself, so that is this
 * class's to do. `container.runInScope()` is not used, because it opens
 * an `OUT_OF_BAND` frame with an empty context.
 *
 * It also runs in a clean async context, captured when it is constructed
 * at boot, outside every async store. Under the sync driver a job runs
 * inside the caller's own async context, and must inherit neither its
 * request, its transaction nor its dispatch chain.
 *
 * Never registered on the container: a framework `typeName` would reserve
 * the name against userland classes, and every app has its own
 * `bootstrap/JobKernel.ts`.
 */
export class JobKernel
{
    public static readonly displayName: string = "JobKernel";

    /** How long `failed()` may run when the job itself has no timeout. */
    public static readonly DEFAULT_FAILED_HOOK_TIMEOUT_MS: number = 60_000;

    private readonly serviceContainer: ServiceContainer;
    private readonly exceptionResolver: JobExceptionResolver;
    private readonly defaultExceptionHandler: DefaultJobExceptionHandler = new DefaultJobExceptionHandler();
    private readonly invoker: JobActionInvoker = new JobActionInvoker();
    private readonly runInCleanContext: <ReturnType>(work: () => ReturnType) => ReturnType;

    public constructor(options: JobKernelOptions)
    {
        this.serviceContainer = options.serviceContainer;
        this.exceptionResolver = new JobExceptionResolver(options.serviceContainer, options.exceptionHandlers);
        this.runInCleanContext = AsyncLocalStorage.snapshot();
    }

    /**
     * Runs one attempt and says how it ended. It rejects only if the
     * kernel itself is broken.
     */
    public async runAttempt(request: JobAttemptRequest): Promise<JobAttemptResult>
    {
        return await this.runInCleanContext(async () =>
            await log().runWithRequestId(request.jobId, async () => await this.runAttemptInOwnScope(request))
        );
    }

    /**
     * Runs a job's `failed()` on its final failure, on a fresh instance in
     * a scope of its own: the failed attempt's scope has ended, and after a
     * crash there was none. Never rejects, since the failure it follows
     * already stands: its own failure is logged and changes nothing. With
     * no class or payload to give it, the hook is skipped, and that is
     * logged, naming the job.
     */
    public async runFailedHook(request: JobAttemptRequest, error: unknown): Promise<void>
    {
        await this.runInCleanContext(async () =>
            await log().runWithRequestId(request.jobId, async () => await this.runFailedHookInOwnScope(request, error))
        );
    }

    private async runAttemptInOwnScope(request: JobAttemptRequest): Promise<JobAttemptResult>
    {
        const attemptRun = this.openAttemptRun(request);

        try
        {
            return await RequestScope.run(attemptRun.frame, async () => await this.runAttemptInFrame(attemptRun));
        }
        finally
        {
            attemptRun.frame.requestScopedInstanceStore.dispose(attemptRun.scopeOutcomeRecorder.outcome);
        }
    }

    private async runFailedHookInOwnScope(request: JobAttemptRequest, error: unknown): Promise<void>
    {
        const attemptRun = this.openAttemptRun(request);

        try
        {
            await RequestScope.run(attemptRun.frame, async () => await this.runFailedHookInFrame(attemptRun, error));
        }
        finally
        {
            attemptRun.frame.requestScopedInstanceStore.dispose(attemptRun.scopeOutcomeRecorder.outcome);
        }
    }

    private openAttemptRun(request: JobAttemptRequest): AttemptRun
    {
        const timeoutController = new AbortController();
        const signal = request.abortSignal === null
            ? timeoutController.signal
            : AbortSignal.any([timeoutController.signal, request.abortSignal]);
        const context = new JobContext({
            jobName: JobKernel.jobNameOf(request.jobClassKey),
            jobId: request.jobId,
            attempt: request.attempt,
            maxAttempts: request.maxAttempts,
            queue: request.queue,
            connection: request.connection,
            signal: signal,
            previousErrorMessage: request.previousErrorMessage,
        });

        return {
            request: request,
            context: context,
            frame: {
                requestScopedInstanceStore: this.serviceContainer.createRequestScopedInstanceStore(),
                channel: RequestScopeChannel.JOB,
                channelContext: context,
                parentFrame: null,
            },
            scopeOutcomeRecorder: new ScopeOutcomeRecorder(),
            timeoutController: timeoutController,
            startedAt: performance.now(),
        };
    }

    private async runAttemptInFrame(attemptRun: AttemptRun): Promise<JobAttemptResult>
    {
        const { request, context, scopeOutcomeRecorder } = attemptRun;
        let jobClass: JobClass | null = null;
        let payload: unknown;

        // A class or payload this process cannot read counts as a failed
        // attempt like any other: during a rolling deploy an older worker
        // can reserve a job only newer code knows, and a newer one will
        // pick it up on a later attempt.
        try
        {
            jobClass = await this.loadJobClass(request.jobClassKey, context.jobName);
            payload = JobPayloadCodec.decode(request.payload);
        }
        catch (preparationFailure)
        {
            scopeOutcomeRecorder.recordFailure("threw");

            return await this.resultOfFailure(attemptRun, preparationFailure, jobClass, null, null);
        }

        const invocation = this.buildInvocation(attemptRun, jobClass, payload);

        if (request.abortSignal?.aborted === true)
        {
            scopeOutcomeRecorder.recordFailure("shutdown");

            return { outcome: "interrupted", durationMs: this.elapsedMs(attemptRun), unsettledWork: null };
        }

        const raced = await this.raceWork(this.invoker.invokeHandle(invocation), request.timeoutMs, request.abortSignal);

        switch (raced.ending.kind)
        {
            case "returned":
                return { outcome: "finished", durationMs: this.elapsedMs(attemptRun) };
            case "threw":
                scopeOutcomeRecorder.recordFailure("threw");

                return await this.resultOfFailure(attemptRun, raced.ending.error, jobClass, invocation, raced.unsettledWork);
            case "timed-out":
            {
                const timedOutError = new JobTimedOutError(context.jobName, raced.ending.timeoutMs);

                scopeOutcomeRecorder.recordFailure("timed-out");
                attemptRun.timeoutController.abort(timedOutError);

                return await this.resultOfFailure(attemptRun, timedOutError, jobClass, invocation, raced.unsettledWork);
            }
            case "interrupted":
                scopeOutcomeRecorder.recordFailure("shutdown");

                return { outcome: "interrupted", durationMs: this.elapsedMs(attemptRun), unsettledWork: raced.unsettledWork };
        }
    }

    private async runFailedHookInFrame(attemptRun: AttemptRun, error: unknown): Promise<void>
    {
        const { request, context, scopeOutcomeRecorder, timeoutController } = attemptRun;
        const channel = log().channel("Queue");
        const logContext = { job: context.jobName, jobId: context.jobId };
        let invocation: JobInvocation;

        try
        {
            const jobClass = await this.loadJobClass(request.jobClassKey, context.jobName);

            invocation = this.buildInvocation(attemptRun, jobClass, JobPayloadCodec.decode(request.payload));
        }
        catch (preparationFailure)
        {
            scopeOutcomeRecorder.recordFailure("threw");
            channel.warn("A failed job's failed() hook was skipped: its class or payload could not be read.", {
                ...logContext,
                error: preparationFailure instanceof Error ? preparationFailure.message : String(preparationFailure),
            });

            return;
        }

        const hookTimeoutMs = request.timeoutMs ?? JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS;
        const raced = await this.raceWork(this.invoker.invokeFailedHook(invocation, error), hookTimeoutMs, request.abortSignal);

        if (raced.ending.kind === "threw")
        {
            scopeOutcomeRecorder.recordFailure("threw");
            channel.error("A failed job's failed() hook threw. The job's failure stands.", {
                ...logContext,
                error: raced.ending.error instanceof Error ? raced.ending.error.message : String(raced.ending.error),
                stack: raced.ending.error instanceof Error ? raced.ending.error.stack : undefined,
            });
        }
        else if (raced.ending.kind === "timed-out")
        {
            scopeOutcomeRecorder.recordFailure("timed-out");
            timeoutController.abort(new JobTimedOutError(context.jobName, raced.ending.timeoutMs));
            channel.error("A failed job's failed() hook passed its timeout. The job's failure stands.", logContext);
        }
        else if (raced.ending.kind === "interrupted")
        {
            scopeOutcomeRecorder.recordFailure("shutdown");
            channel.warn("A failed job's failed() hook was interrupted. The job's failure stands.", logContext);
        }
    }

    /**
     * Waits for `work`, its timeout or `abortSignal`, whichever comes
     * first. Nothing on this thread can stop code running on it, so when
     * the wait ends first the work carries on, unless it honours the
     * signal: the ended scope refuses its ORM work, it comes back as
     * `unsettledWork`, and a late rejection is logged once and goes no
     * further.
     */
    private async raceWork(
        work: Promise<void>,
        timeoutMs: number | null,
        abortSignal: AbortSignal | null
    ): Promise<{ readonly ending: AttemptEnding; readonly unsettledWork: Promise<unknown> | null }>
    {
        let workSettled = false;
        let waitEnded = false;

        const settledWork: Promise<AttemptEnding> = work.then(
            (): AttemptEnding =>
            {
                workSettled = true;

                return { kind: "returned" };
            },
            (error: unknown): AttemptEnding =>
            {
                workSettled = true;

                if (waitEnded)
                {
                    log().channel("Queue").warn("A job's code failed after its attempt had already ended.", {
                        error: error instanceof Error ? error.message : String(error),
                    });
                }

                return { kind: "threw", error: error };
            }
        );

        const endedEarly = Promise.withResolvers<AttemptEnding>();
        const onAbort = (): void => endedEarly.resolve({ kind: "interrupted" });
        const timeoutTimer = timeoutMs === null
            ? null
            : setTimeout(() => endedEarly.resolve({ kind: "timed-out", timeoutMs: timeoutMs }), timeoutMs);

        timeoutTimer?.unref();
        abortSignal?.addEventListener("abort", onAbort, { once: true });

        const ending = await Promise.race([settledWork, endedEarly.promise]);

        waitEnded = true;

        if (timeoutTimer !== null)
        {
            clearTimeout(timeoutTimer);
        }

        abortSignal?.removeEventListener("abort", onAbort);

        return { ending: ending, unsettledWork: workSettled ? null : settledWork };
    }

    /**
     * Runs the exception chain and turns its decision into the attempt's
     * result.
     */
    private async resultOfFailure(
        attemptRun: AttemptRun,
        error: unknown,
        jobClass: JobClass | null,
        invocation: JobInvocation | null,
        unsettledWork: Promise<unknown> | null
    ): Promise<JobAttemptResult>
    {
        const { request } = attemptRun;
        const outcome = await this.decideOutcome(attemptRun, error, jobClass, invocation);
        const durationMs = this.elapsedMs(attemptRun);

        if (outcome.kind === "drop")
        {
            return { outcome: "dropped", error: error, durationMs: durationMs, unsettledWork: unsettledWork };
        }

        // A retry past the last attempt is a failure, so a handler cannot
        // keep a job alive for ever.
        if (outcome.kind === "retry" && request.attempt < request.maxAttempts)
        {
            return {
                outcome: "retry",
                error: error,
                delay: outcome.retryAfter ?? request.backoff.delayForAttempt(request.attempt),
                durationMs: durationMs,
                unsettledWork: unsettledWork,
            };
        }

        return { outcome: "failed", error: error, durationMs: durationMs, unsettledWork: unsettledWork };
    }

    /**
     * The chain: the job's own handler, then the kernel's, then the
     * framework's default, which always decides. A handler that crashes
     * never replaces the original failure, and however many layers it
     * passes through, it is reported once.
     */
    private async decideOutcome(
        attemptRun: AttemptRun,
        error: unknown,
        jobClass: JobClass | null,
        invocation: JobInvocation | null
    ): Promise<JobOutcome>
    {
        const { context, frame } = attemptRun;
        let reported = false;

        if (jobClass !== null && invocation !== null)
        {
            const perJobResolution = await this.invoker.runPerJobExceptionHandler(error, invocation);

            if (perJobResolution.outcome !== null)
            {
                return perJobResolution.outcome;
            }

            reported = perJobResolution.reported;
        }

        try
        {
            const resolution = await this.exceptionResolver.resolveAndRun(
                error,
                context,
                frame.requestScopedInstanceStore,
                reported
            );

            if (resolution.outcome !== null)
            {
                return resolution.outcome;
            }

            reported = resolution.reported;
        }
        catch (handlerCrash)
        {
            // The resolver reports before it renders, so a crash in render()
            // has already written the failure's one entry; a crash in
            // report() forfeits it, and this entry is the loud signal.
            reported = true;
            log().channel("Queue").error("A job exception handler crashed, so the framework default decides.", {
                job: context.jobName,
                jobId: context.jobId,
                handlerCrash: handlerCrash instanceof Error ? handlerCrash.message : String(handlerCrash),
                handlerStack: handlerCrash instanceof Error ? handlerCrash.stack : undefined,
            });
        }

        if (reported === false)
        {
            writeJobExceptionReport(this.defaultExceptionHandler.report(error, context), context);
        }

        return this.defaultExceptionHandler.render(error, context);
    }

    /**
     * Finds a class by the key a row names. The key comes from outside the
     * process, so it is checked against the container's own classes, and
     * the class it finds must carry the job brand before anything runs.
     */
    private async loadJobClass(jobClassKey: string, jobName: string): Promise<JobClass>
    {
        let loadedClass: unknown;

        try
        {
            loadedClass = await this.serviceContainer.loadConstructorByClassKey(jobClassKey);
        }
        catch (loadFailure)
        {
            throw new JobClassNotFoundError(jobClassKey, { cause: loadFailure });
        }

        if (JobProtocol.isJobClass(loadedClass) === false)
        {
            throw new InvalidJobClassError(jobName, "not-a-job");
        }

        const jobClass = loadedClass as JobClass;
        const lifetime = this.serviceContainer.findRegisteredLifetime(jobClass);

        if (lifetime !== null && lifetime !== Lifetime.TRANSIENT)
        {
            throw new InvalidJobClassError(jobName, "not-transient");
        }

        return jobClass;
    }

    private buildInvocation(attemptRun: AttemptRun, jobClass: JobClass, payload: unknown): JobInvocation
    {
        return {
            jobClass: jobClass,
            payload: payload,
            context: attemptRun.context,
            serviceContainer: this.serviceContainer,
            requestScopedInstanceStore: attemptRun.frame.requestScopedInstanceStore,
        };
    }

    private elapsedMs(attemptRun: AttemptRun): number
    {
        return Math.round(performance.now() - attemptRun.startedAt);
    }

    /**
     * A class key ends in the name the source declares, which minification
     * does not touch.
     */
    private static jobNameOf(jobClassKey: string): string
    {
        return jobClassKey.slice(jobClassKey.lastIndexOf("#") + 1);
    }
}
