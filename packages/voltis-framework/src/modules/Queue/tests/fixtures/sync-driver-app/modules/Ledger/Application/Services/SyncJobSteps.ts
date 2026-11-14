import type { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import type { JobOutcome } from "@voltis/modules/Job/JobOutcome";

/**
 * What a fixture job's `handle()` hands the step a case set for it. The
 * job's name is a literal each class writes, never read from the class,
 * so a suite can tell which of the fixture's jobs ran.
 */
export type SyncJobRun = {
    readonly jobName: string;
    readonly payload: unknown;

    /** The job's `this.context`. */
    readonly context: JobContext;
};

/** What a fixture job's `failed()` hands the step a case set for it. */
export type FailedHookRun = SyncJobRun & {
    readonly error: unknown;
};

/**
 * How the handler attached to `SelfHandledJob` behaves. A step left out
 * behaves as the base class does: `report()` writes an error entry built
 * from the failure, and `render()` passes the decision on.
 */
export type HandlerSteps = {
    readonly report?: (error: unknown, context: JobContext) => ExceptionReport;
    readonly render?: (error: unknown, context: JobContext) => JobOutcome | null;
};

type HandleStep = (run: SyncJobRun) => Promise<void> | void;

type FailedHookStep = (run: FailedHookRun) => Promise<void> | void;

/**
 * What the fixture's jobs and handler do, set by the suite that runs
 * them: each calls the step set for it, and does nothing when none is.
 * The steps run inside the job's own async context, so a step can read
 * the frame, the async stores and the sync job chain the job runs in,
 * and queue another job from there. It keeps only the steps, never a
 * run, and a suite resets it after each case.
 */
export class SyncJobSteps
{
    private static handleStep: HandleStep | null = null;

    private static failedHookStep: FailedHookStep | null = null;

    private static handlerSteps: HandlerSteps = {};

    /** What every fixture job's `handle()` does. */
    public static whenHandled(step: HandleStep): void
    {
        SyncJobSteps.handleStep = step;
    }

    /** What every fixture job's `failed()` does. */
    public static whenFailedHookRuns(step: FailedHookStep): void
    {
        SyncJobSteps.failedHookStep = step;
    }

    /** How the handler attached to `SelfHandledJob` behaves. */
    public static handlerBehaves(steps: HandlerSteps): void
    {
        SyncJobSteps.handlerSteps = steps;
    }

    public static reset(): void
    {
        SyncJobSteps.handleStep = null;
        SyncJobSteps.failedHookStep = null;
        SyncJobSteps.handlerSteps = {};
    }

    public static async runHandle(run: SyncJobRun): Promise<void>
    {
        await SyncJobSteps.handleStep?.(run);
    }

    public static async runFailedHook(run: FailedHookRun): Promise<void>
    {
        await SyncJobSteps.failedHookStep?.(run);
    }

    public static handler(): HandlerSteps
    {
        return SyncJobSteps.handlerSteps;
    }
}
