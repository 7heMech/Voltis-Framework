/**
 * A worker under a supervisor tells it it is taking jobs, and how long
 * its stop may take: its drain, the shutdown that follows, and a buffer.
 */
export type WorkerReadyMessage = {
    readonly type: "ready";
    readonly stopBudgetMs: number;
};

/** What a worker sends its supervisor over the IPC channel. */
export type WorkerMessage = WorkerReadyMessage;
