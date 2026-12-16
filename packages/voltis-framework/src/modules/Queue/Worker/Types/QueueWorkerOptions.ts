import type { QueueSelection } from "#voltis/modules/Queue/Types/QueueSelection";

/** How one queue worker runs, as `queue:work` was asked to run it. */
export type QueueWorkerOptions = {
    readonly connectionName: string;
    readonly selection: QueueSelection;

    /**
     * How many jobs this worker takes before it exits for recycling, or
     * `null` for no limit. Counted per worker, never across workers, and
     * only the jobs of the application's queues: a job on the framework's
     * own queue, which every worker also serves, is not counted.
     */
    readonly maxJobs: number | null;

    /**
     * How long this worker runs before it exits for recycling, or `null` for
     * no limit. A job that is running when it passes finishes first.
     */
    readonly maxRuntimeMs: number | null;

    /**
     * How long the app's shutdown may take once the worker has returned,
     * `app.shutdown.timeoutMs`. A worker that ends while a job's code is
     * still running has its lease thread watch for that long, plus the
     * thread's grace period, for a main thread that stops answering as the
     * process exits.
     */
    readonly shutdownTimeoutMs: number;
};
