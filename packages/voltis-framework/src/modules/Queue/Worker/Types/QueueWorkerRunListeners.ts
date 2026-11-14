/** What a caller of `QueueWorker.run()` hears about the run. */
export type QueueWorkerRunListeners = {
    /**
     * Called once, when the worker's store is ready and its lease thread has
     * started, just before it takes its first job. A worker stopped before
     * then never calls it.
     */
    readonly onTakingJobs: () => void;
};
