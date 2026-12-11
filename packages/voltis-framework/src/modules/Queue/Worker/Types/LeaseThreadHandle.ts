import type {
    LeaseThreadInstruction,
    LeaseThreadReport,
    LeaseThreadStart,
} from "#voltis/modules/Queue/Worker/Types/LeaseThreadMessage";

/**
 * What a worker's main thread needs of its lease thread, which a `Worker`
 * from `node:worker_threads` gives: its reports, its failure and its exit,
 * a way to send it instructions, and a way to let the process end without
 * it.
 */
export type LeaseThreadHandle = {
    on(event: "message", listener: (report: LeaseThreadReport) => void): unknown;
    on(event: "error", listener: (threadError: Error) => void): unknown;
    on(event: "exit", listener: (exitCode: number) => void): unknown;

    once(event: "message", listener: (report: LeaseThreadReport) => void): unknown;
    once(event: "error", listener: (threadError: Error) => void): unknown;
    once(event: "exit", listener: (exitCode: number) => void): unknown;

    off(event: "message", listener: (report: LeaseThreadReport) => void): unknown;
    off(event: "error", listener: (threadError: Error) => void): unknown;
    off(event: "exit", listener: (exitCode: number) => void): unknown;

    postMessage(instruction: LeaseThreadInstruction): void;

    unref(): void;
};

/**
 * Starts a lease thread with `start` as its `workerData`. A worker passes
 * `LeaseKeeper.startThreadFromEntry`, which re-enters the app's own entry;
 * a test passes one that runs the thread in-process.
 */
export type LeaseThreadStarter = (start: LeaseThreadStart) => LeaseThreadHandle;
