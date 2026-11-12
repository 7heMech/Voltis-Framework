import { AsyncLocalStorage } from "node:async_hooks";

import { ScopeOutcomeRecorder } from "@voltis/modules/Container/Lifetime/ScopeOutcomeRecorder";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { EventProtocol } from "@voltis/modules/Events/EventProtocol";
import type { ListenerConstructor } from "@voltis/modules/Events/Types/ListenerConstructor";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { JobClassNotFoundError } from "@voltis/modules/Job/Errors/JobClassNotFoundError";
import { JobTimedOutError } from "@voltis/modules/Job/Errors/JobTimedOutError";
import { DefaultJobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/DefaultJobExceptionHandler";
import type { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { JobExceptionResolver } from "@voltis/modules/Job/ExceptionHandling/JobExceptionResolver";
import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { writeJobExceptionReport } from "@voltis/modules/Job/ExceptionHandling/writeJobExceptionReport";
import { JobActionInvoker } from "@voltis/modules/Job/Invocation/JobActionInvoker";
import type { JobInvocation } from "@voltis/modules/Job/Invocation/JobActionInvoker";
import { QueuedListenerInvoker } from "@voltis/modules/Job/Invocation/QueuedListenerInvoker";
import type { QueuedListenerInvocation } from "@voltis/modules/Job/Invocation/QueuedListenerInvoker";
import { JobClassGuard } from "@voltis/modules/Job/JobClassGuard";
import { JobContext } from "@voltis/modules/Job/JobContext";
import type { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import { JobProtocol } from "@voltis/modules/Job/JobProtocol";
import { JobPayloadCodec } from "@voltis/modules/Job/Payload/JobPayloadCodec";
import { QueuedListenerPayload } from "@voltis/modules/Job/Payload/QueuedListenerPayload";
import type { JobAttemptLogContext } from "@voltis/modules/Job/Types/JobAttemptLogContext";
import type { JobAttemptRequest } from "@voltis/modules/Job/Types/JobAttemptRequest";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import type { QueuedClassRole } from "@voltis/modules/Job/Types/QueuedClassRole";
import { log } from "@voltis/modules/Logging/Helpers/log";

export type JobKernelOptions = {
    readonly serviceContainer: ServiceContainer;
    readonly exceptionHandlers: readonly JobExceptionHandlerMapping[];

    /** The framework's own jobs, found by the key a row names. */
    readonly frameworkJobs: FrameworkJobRegistry;
};

/** How the job's own code ended, or what ended the wait for it. */
type AttemptEnding =
    | { readonly kind: "returned" }
    | { readonly kind: "threw"; readonly error: unknown }
    | { readonly kind: "timed-out"; readonly timeoutMs: number }
    | { readonly kind: "interrupted" };

/**
 * What an attempt runs, once its classes are loaded and its data
 * decoded: a job, or a delivery to a queued listener.
 */
type PreparedWork =
    | { readonly kind: "job"; readonly invocation: JobInvocation }
    | { readonly kind: "listener"; readonly invocation: QueuedListenerInvocation };

/** One attempt's shared state, passed down the steps that run it. */
type AttemptRun = {
    readonly request: JobAttemptRequest;
    readonly context: JobContext;
    readonly logContext: JobAttemptLogContext;
    readonly frame: RequestScopeFrame;
    readonly scopeOutcomeRecorder: ScopeOutcomeRecorder;
    readonly timeoutController: AbortController;
    readonly startedAt: number;
};

/**
 * Runs queued jobs: the job channel's runtime, as `ConsoleKernel` is the
 * console's. A queue driver or worker hands it one attempt at a time.
 *
 * It runs deliveries to queued listeners too. One loads the listener's
 * class and its event's by their keys, rebuilds the event, and calls the
 * listener's `handle()`, with the same frame, timeout and exception
 * chain a job gets, apart from the job's own handler: a listener has
 * none, and no `failed()` hook.
 *
 * One of the framework's own jobs is a job in every way but how its
 * class is found: by the key it is registered under in the
 * `FrameworkJobRegistry`, since the framework's classes are not scanned.
 *
 * Each attempt is a request of its own. It runs in a `JOB` frame with no
 * parent, over a fresh store it disposes with the attempt's outcome, so
 * the attempt gets its own unit of work, its own request-scoped services,
 * and the request-end report and leak sweep that hang off the store. A
 * frame opened by hand disposes nothing by itself, so that is this
 * class's to do. `container.runInScope()` is not used, because it opens
 * an `OUT_OF_BAND` frame with an empty context. An attempt that passes
 * its timeout has its scope ended at once, since its code may still be
 * running, and its exception chain decides in a scope of its own, over
 * the attempt's context.
 *
 * An attempt asked to stop before its work starts is interrupted, never
 * failed, even when its class or data could not be read, and a
 * `failed()` hook asked to stop before it starts is not run.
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
    private readonly frameworkJobs: FrameworkJobRegistry;
    private readonly exceptionResolver: JobExceptionResolver;
    private readonly defaultExceptionHandler: DefaultJobExceptionHandler = new DefaultJobExceptionHandler();
    private readonly invoker: JobActionInvoker = new JobActionInvoker();
    private readonly listenerInvoker: QueuedListenerInvoker = new QueuedListenerInvoker();
    private readonly runInCleanContext: <ReturnType>(work: () => ReturnType) => ReturnType;

    public constructor(options: JobKernelOptions)
    {
        this.serviceContainer = options.serviceContainer;
        this.frameworkJobs = options.frameworkJobs;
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
            await log().runWithRequestId(request.jobId, async () =>
                await JobKernel.enterAttemptContext(request, async () => await this.runAttemptInOwnScope(request))
            )
        );
    }

    /**
     * Runs a job's `failed()` on its final failure, on a fresh instance in
     * a scope of its own: the failed attempt's scope has ended, and after a
     * crash there was none. Never rejects, since the failure it follows
     * already stands: its own failure is logged and changes nothing. With
     * no class or payload to give it, the hook is skipped, and that is
     * logged, naming the job. A queued listener has no `failed()` hook,
     * so for a delivery to one this does nothing.
     */
    public async runFailedHook(request: JobAttemptRequest, error: unknown): Promise<void>
    {
        if (request.kind === "listener")
        {
            return;
        }

        await this.runInCleanContext(async () =>
            await log().runWithRequestId(request.jobId, async () =>
                await JobKernel.enterAttemptContext(request, async () => await this.runFailedHookInOwnScope(request, error))
            )
        );
    }

    private static async enterAttemptContext<ResultType>(
        request: JobAttemptRequest,
        work: () => Promise<ResultType>
    ): Promise<ResultType>
    {
        return request.enterAttemptContext === null ? await work() : await request.enterAttemptContext(work);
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
            // A timed-out attempt's scope has already ended, at its timeout.
            if (attemptRun.frame.requestScopedInstanceStore.isDisposed === false)
            {
                this.endAttemptScope(attemptRun);
            }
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
            jobName: JobProtocol.jobNameOf(request.jobClassKey),
            jobId: request.jobId,
            attempt: request.attempt,
            maxAttempts: request.maxAttempts,
            queue: request.queue,
            connection: request.connection,
            queuedAt: request.queuedAt,
            signal: signal,
            previousErrorMessage: request.previousErrorMessage,
        });

        return {
            request: request,
            context: context,
            logContext: {
                job: context.jobName,
                jobId: request.jobId,
                attempt: request.attempt,
                maxAttempts: request.maxAttempts,
                queue: request.queue,
                connection: request.connection,
                worker: request.workerId,
            },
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
        let work: PreparedWork;

        // A class or data this process cannot read counts as a failed
        // attempt like any other: during a rolling deploy an older worker
        // can reserve work only newer code knows, and a newer one will
        // pick it up on a later attempt. An attempt asked to stop before
        // its work started never ran, whether its preparation failed or
        // not, so it is interrupted, never failed: the job goes back as it
        // was.
        try
        {
            work = await this.prepareWork(attemptRun);
        }
        catch (preparationFailure)
        {
            if (JobKernel.isStopRequested(request))
            {
                return this.interruptedBeforeStart(attemptRun);
            }

            scopeOutcomeRecorder.recordFailure("threw");

            return await this.resultOfFailure(attemptRun, preparationFailure, null, null);
        }

        if (JobKernel.isStopRequested(request))
        {
            return this.interruptedBeforeStart(attemptRun);
        }

        const raced = await this.raceWork(
            this.runPreparedWork(work),
            request.timeoutMs,
            request.abortSignal,
            attemptRun.logContext
        );

        switch (raced.ending.kind)
        {
            case "returned":
                return { outcome: "finished", durationMs: this.elapsedMs(attemptRun) };
            case "threw":
                scopeOutcomeRecorder.recordFailure("threw");

                return await this.resultOfFailure(attemptRun, raced.ending.error, work, raced.unsettledWork);
            case "timed-out":
            {
                const timedOutError = new JobTimedOutError(context.jobName, raced.ending.timeoutMs);

                scopeOutcomeRecorder.recordFailure("timed-out");
                attemptRun.timeoutController.abort(timedOutError);

                // The job's code may still be running, and nothing it does
                // from here may stand: its scope ends now, so its unit of
                // work refuses a late commit, and the exception chain runs
                // in a scope of its own while it decides.
                this.endAttemptScope(attemptRun);

                return await this.inExceptionChainScope(attemptRun, async (chainRun) =>
                    await this.resultOfFailure(chainRun, timedOutError, JobKernel.rebindWork(work, chainRun), raced.unsettledWork)
                );
            }
            case "interrupted":
                scopeOutcomeRecorder.recordFailure("shutdown");

                return { outcome: "interrupted", durationMs: this.elapsedMs(attemptRun), unsettledWork: raced.unsettledWork };
        }
    }

    /**
     * A method rather than an inline check, so the compiler does not treat
     * one reading of the signal as true for the rest of the method: a stop
     * can come while the work is being prepared, between two readings.
     */
    private static isStopRequested(request: JobAttemptRequest): boolean
    {
        return request.abortSignal?.aborted === true;
    }

    private interruptedBeforeStart(attemptRun: AttemptRun): JobAttemptResult
    {
        attemptRun.scopeOutcomeRecorder.recordFailure("shutdown");

        return { outcome: "interrupted", durationMs: this.elapsedMs(attemptRun), unsettledWork: null };
    }

    /** Ends the attempt's scope, disposing its store with the outcome recorded so far. */
    private endAttemptScope(attemptRun: AttemptRun): void
    {
        attemptRun.frame.requestScopedInstanceStore.dispose(attemptRun.scopeOutcomeRecorder.outcome);
    }

    /**
     * Runs a timed-out attempt's exception chain in a `JOB` frame of its
     * own, with the attempt's context (its state map included) over a
     * fresh store, disposed once the chain has decided. The handlers it
     * resolves are built from that store, never the attempt's, which has
     * ended.
     */
    private async inExceptionChainScope<ResultType>(
        attemptRun: AttemptRun,
        work: (chainRun: AttemptRun) => Promise<ResultType>
    ): Promise<ResultType>
    {
        const chainRun: AttemptRun = {
            ...attemptRun,
            frame: {
                ...attemptRun.frame,
                requestScopedInstanceStore: this.serviceContainer.createRequestScopedInstanceStore(),
            },
            scopeOutcomeRecorder: new ScopeOutcomeRecorder(),
        };

        try
        {
            return await RequestScope.run(chainRun.frame, async () => await work(chainRun));
        }
        catch (chainFailure)
        {
            chainRun.scopeOutcomeRecorder.recordFailure("threw");

            throw chainFailure;
        }
        finally
        {
            chainRun.frame.requestScopedInstanceStore.dispose(chainRun.scopeOutcomeRecorder.outcome);
        }
    }

    /** The same work, its handlers to be resolved from `chainRun`'s store. */
    private static rebindWork(work: PreparedWork, chainRun: AttemptRun): PreparedWork
    {
        return work.kind === "job"
            ? { kind: "job", invocation: { ...work.invocation, requestScopedInstanceStore: chainRun.frame.requestScopedInstanceStore } }
            : work;
    }

    /** Loads what the attempt names by key, and decodes its data. */
    private async prepareWork(attemptRun: AttemptRun): Promise<PreparedWork>
    {
        const { request, context } = attemptRun;

        switch (request.kind)
        {
            case "job":
            case "framework":
            {
                const jobClass = await this.loadJobClass(request, context.jobName);

                return {
                    kind: "job",
                    invocation: this.buildInvocation(attemptRun, jobClass, JobPayloadCodec.decode(request.payload)),
                };
            }
            case "listener":
                return { kind: "listener", invocation: await this.prepareListenerInvocation(attemptRun) };
        }
    }

    /**
     * Loads a queued listener's class and its event's, both named by keys
     * from a row, so each must carry its brand before anything runs: a
     * listener with a `handle()`, and an application event, never a domain
     * event, which is never queued.
     */
    private async prepareListenerInvocation(attemptRun: AttemptRun): Promise<QueuedListenerInvocation>
    {
        const { request, context, frame } = attemptRun;
        const listenerClass = await this.loadClassByKey(request.jobClassKey, "listener");

        if (JobKernel.isListenerClassWithHandle(listenerClass) === false)
        {
            throw new InvalidJobClassError(context.jobName, "not-a-listener", "listener");
        }

        const delivery = QueuedListenerPayload.decode(request.payload);
        const eventClass = await this.loadClassByKey(delivery.eventClassKey, "event");

        if (EventProtocol.isEventClass(eventClass) === false || EventProtocol.isReleasedByCommit(eventClass))
        {
            throw new InvalidJobClassError(JobProtocol.jobNameOf(delivery.eventClassKey), "not-an-event", "event");
        }

        // The brand check above proved it a class, so it has a prototype.
        const eventPrototype = (eventClass as { readonly prototype: object }).prototype;
        const event = QueuedListenerPayload.rebuild(eventPrototype, delivery.fields);

        return {
            listenerClass: listenerClass as ListenerConstructor,
            event: event as DispatchableEvent,
            serviceContainer: this.serviceContainer,
            requestScopedInstanceStore: frame.requestScopedInstanceStore,
        };
    }

    private async runPreparedWork(work: PreparedWork): Promise<void>
    {
        switch (work.kind)
        {
            case "job":
                await this.invoker.invokeHandle(work.invocation);

                return;
            case "listener":
                await this.listenerInvoker.invokeHandle(work.invocation);

                return;
        }
    }

    private async runFailedHookInFrame(attemptRun: AttemptRun, error: unknown): Promise<void>
    {
        const { request, context, scopeOutcomeRecorder, timeoutController } = attemptRun;
        const channel = log().channel("Queue");
        const logContext = attemptRun.logContext;
        let invocation: JobInvocation;

        try
        {
            const jobClass = await this.loadJobClass(request, context.jobName);

            invocation = this.buildInvocation(attemptRun, jobClass, JobPayloadCodec.decode(request.payload));
        }
        catch (preparationFailure)
        {
            if (JobKernel.isStopRequested(request))
            {
                this.skipFailedHookAskedToStop(attemptRun, logContext);

                return;
            }

            scopeOutcomeRecorder.recordFailure("threw");
            channel.warn("A failed job's failed() hook was skipped: its class or payload could not be read.", {
                ...logContext,
                error: ThrownValueDescriber.messageOf(preparationFailure),
            });

            return;
        }

        if (JobKernel.isStopRequested(request))
        {
            this.skipFailedHookAskedToStop(attemptRun, logContext);

            return;
        }

        const hookTimeoutMs = request.timeoutMs ?? JobKernel.DEFAULT_FAILED_HOOK_TIMEOUT_MS;
        const raced = await this.raceWork(
            this.invoker.invokeFailedHook(invocation, error),
            hookTimeoutMs,
            request.abortSignal,
            logContext
        );

        if (raced.ending.kind === "threw")
        {
            scopeOutcomeRecorder.recordFailure("threw");
            channel.error("A failed job's failed() hook threw. The job's failure stands.", {
                ...logContext,
                error: ThrownValueDescriber.messageOf(raced.ending.error),
                stack: ThrownValueDescriber.stackOf(raced.ending.error),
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

    /** A hook asked to stop before it started is not started: its failure stands without it. */
    private skipFailedHookAskedToStop(attemptRun: AttemptRun, logContext: Readonly<Record<string, unknown>>): void
    {
        attemptRun.scopeOutcomeRecorder.recordFailure("shutdown");
        log().channel("Queue").warn(
            "A failed job's failed() hook was not run: it was asked to stop before it started. The job's failure stands.",
            logContext
        );
    }

    /**
     * Waits for `work`, its timeout or `abortSignal`, whichever comes
     * first. Its callers check the signal just before they start `work`,
     * since an `abort` listener added after the signal fired never runs.
     * Nothing on this thread can stop code running on it, so when the wait
     * ends first the work carries on, unless it honours the signal: the
     * ended scope refuses its ORM work, it comes back as `unsettledWork`,
     * and a late rejection is logged once and goes no further.
     */
    private async raceWork(
        work: Promise<void>,
        timeoutMs: number | null,
        abortSignal: AbortSignal | null,
        logContext: JobAttemptLogContext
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
                        ...logContext,
                        error: ThrownValueDescriber.messageOf(error),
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
        work: PreparedWork | null,
        unsettledWork: Promise<unknown> | null
    ): Promise<JobAttemptResult>
    {
        const { request } = attemptRun;
        const outcome = await this.decideOutcome(attemptRun, error, work);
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
     * passes through, it is reported once, and not at all when a sync job
     * the attempt queued has already reported it. `work` is `null` when
     * the attempt failed before its work was prepared; the job's own
     * handler runs only for a job that was.
     */
    private async decideOutcome(attemptRun: AttemptRun, error: unknown, work: PreparedWork | null): Promise<JobOutcome>
    {
        const { context, frame, request } = attemptRun;
        let reported = request.isFailureReportedWithin !== null && request.isFailureReportedWithin(error);

        if (work !== null && work.kind === "job")
        {
            const perJobResolution = await this.invoker.runPerJobExceptionHandler(error, work.invocation, reported);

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
                reported,
                attemptRun.logContext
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
            // has already written the failure's one entry. A crash before
            // that, in resolving the handler or in its report(), leaves the
            // failure unreported, so this entry carries the failure too: it
            // is the failure's one entry, or a second one naming the crash.
            reported = true;
            log().channel("Queue").error("A job exception handler crashed, so the framework default decides.", {
                ...attemptRun.logContext,
                error: ThrownValueDescriber.messageOf(error),
                stack: ThrownValueDescriber.stackOf(error),
                handlerCrash: ThrownValueDescriber.messageOf(handlerCrash),
                handlerStack: ThrownValueDescriber.stackOf(handlerCrash),
            });
        }

        if (reported === false)
        {
            writeJobExceptionReport(this.defaultExceptionHandler.report(error, context), attemptRun.logContext);
        }

        return this.defaultExceptionHandler.render(error, context);
    }

    /**
     * Finds a job's class by the key a row names. The key comes from
     * outside the process, so it is looked up among the container's own
     * classes, or, for one of the framework's own jobs, in their registry,
     * and the class it finds must carry the job brand before anything
     * runs. A key this process does not know is a failed attempt like any
     * other, since an older worker can reserve a job only newer code
     * knows.
     */
    private async loadJobClass(request: JobAttemptRequest, jobName: string): Promise<JobClass>
    {
        const loadedClass = request.kind === "framework"
            ? this.findFrameworkJobClass(request.jobClassKey)
            : await this.loadClassByKey(request.jobClassKey, "job");

        return JobClassGuard.requireRunnable(this.serviceContainer, loadedClass, jobName);
    }

    private findFrameworkJobClass(frameworkJobKey: string): JobClass
    {
        const jobClass = this.frameworkJobs.findByKey(frameworkJobKey);

        if (jobClass === null)
        {
            throw new JobClassNotFoundError(frameworkJobKey, "job");
        }

        return jobClass;
    }

    /** A class by the key a row names, unchecked: its caller checks its brand. */
    private async loadClassByKey(classKey: string, role: QueuedClassRole): Promise<unknown>
    {
        try
        {
            return await this.serviceContainer.loadConstructorByClassKey(classKey);
        }
        catch (loadFailure)
        {
            throw new JobClassNotFoundError(classKey, role, { cause: loadFailure });
        }
    }

    private static isListenerClassWithHandle(value: unknown): boolean
    {
        if (EventProtocol.isListenerClass(value) === false)
        {
            return false;
        }

        const prototype: unknown = Reflect.get(value as object, "prototype");

        return typeof prototype === "object" && prototype !== null && typeof Reflect.get(prototype, "handle") === "function";
    }

    private buildInvocation(attemptRun: AttemptRun, jobClass: JobClass, payload: unknown): JobInvocation
    {
        return {
            jobClass: jobClass,
            isFrameworkJob: attemptRun.request.kind === "framework",
            payload: payload,
            context: attemptRun.context,
            attemptLogContext: attemptRun.logContext,
            serviceContainer: this.serviceContainer,
            requestScopedInstanceStore: attemptRun.frame.requestScopedInstanceStore,
        };
    }

    private elapsedMs(attemptRun: AttemptRun): number
    {
        return Math.round(performance.now() - attemptRun.startedAt);
    }
}
