import type { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import type { JobContext } from "#voltis/modules/Job/JobContext";
import type { JobOutcome } from "#voltis/modules/Job/JobOutcome";
import type { AttemptLedger } from "./AttemptLedger";
import type { ReportPublishedEvent } from "../Events/ReportPublishedEvent";

/** What a fixture job's `handle()` hands the step a case set for it. */
export type HandleCall = {
    readonly job: object;
    readonly payload: unknown;

    /** The job's `this.context`. */
    readonly context: JobContext;

    /** The `JobContext` its `handle()` was given as a parameter. */
    readonly parameterContext: JobContext;

    /** The ledger its constructor was given. */
    readonly constructorLedger: AttemptLedger;

    /** The ledger its `handle()` was given as a parameter. */
    readonly parameterLedger: AttemptLedger;

    /** The job's own `commit()`, as its code would call it. */
    readonly commit: () => Promise<void>;
};

/** What a fixture job's `failed()` hands the step a case set for it. */
export type FailedHookCall = {
    readonly job: object;
    readonly payload: unknown;
    readonly context: JobContext;
    readonly error: unknown;
};

/** What the fixture's queued listener hands the step a case set for it. */
export type ListenerCall = {
    readonly listener: object;
    readonly event: ReportPublishedEvent;
    readonly ledger: AttemptLedger;
};

/**
 * How one of the fixture's job exception handlers behaves. A step left
 * out behaves as the base class does: `report()` writes an error entry
 * built from the failure, and `render()` passes the decision on.
 */
export type HandlerSteps = {
    /** Runs as the handler is built, so throwing from it fails the handler's resolution. */
    readonly construct?: () => void;
    readonly report?: (error: unknown, context: JobContext) => ExceptionReport;
    readonly render?: (error: unknown, context: JobContext) => Promise<JobOutcome | null> | JobOutcome | null;
};

type HandleStep = (call: HandleCall) => Promise<void> | void;

type FailedHookStep = (call: FailedHookCall) => Promise<void> | void;

type ListenerStep = (call: ListenerCall) => Promise<void> | void;

/**
 * What the fixture's jobs, listener and handlers do, set by the suite
 * that runs them: each calls the step set for it, and does nothing
 * when none is. It keeps only the steps, never a call, so nothing it
 * holds keeps an attempt's objects alive. A suite resets it after each
 * case.
 */
export class FixtureBehaviour
{
    private static handleStep: HandleStep | null = null;

    private static failedHookStep: FailedHookStep | null = null;

    private static listenerStep: ListenerStep | null = null;

    private static ownHandlerSteps: HandlerSteps = {};

    private static mappedHandlerSteps: HandlerSteps = {};

    /** What every fixture job's `handle()` does. */
    public static whenHandled(step: HandleStep): void
    {
        FixtureBehaviour.handleStep = step;
    }

    /** What every fixture job's `failed()` does. */
    public static whenFailedHookRuns(step: FailedHookStep): void
    {
        FixtureBehaviour.failedHookStep = step;
    }

    /** What the queued listener's `handle()` does. */
    public static whenListenerHandles(step: ListenerStep): void
    {
        FixtureBehaviour.listenerStep = step;
    }

    /** How the handler attached to `SelfHandledJob` behaves. */
    public static ownHandlerBehaves(steps: HandlerSteps): void
    {
        FixtureBehaviour.ownHandlerSteps = steps;
    }

    /** How the handler a suite maps on the kernel behaves. */
    public static mappedHandlerBehaves(steps: HandlerSteps): void
    {
        FixtureBehaviour.mappedHandlerSteps = steps;
    }

    public static reset(): void
    {
        FixtureBehaviour.handleStep = null;
        FixtureBehaviour.failedHookStep = null;
        FixtureBehaviour.listenerStep = null;
        FixtureBehaviour.ownHandlerSteps = {};
        FixtureBehaviour.mappedHandlerSteps = {};
    }

    public static async runHandle(call: HandleCall): Promise<void>
    {
        await FixtureBehaviour.handleStep?.(call);
    }

    public static async runFailedHook(call: FailedHookCall): Promise<void>
    {
        await FixtureBehaviour.failedHookStep?.(call);
    }

    public static async runListener(call: ListenerCall): Promise<void>
    {
        await FixtureBehaviour.listenerStep?.(call);
    }

    public static ownHandler(): HandlerSteps
    {
        return FixtureBehaviour.ownHandlerSteps;
    }

    public static mappedHandler(): HandlerSteps
    {
        return FixtureBehaviour.mappedHandlerSteps;
    }
}
